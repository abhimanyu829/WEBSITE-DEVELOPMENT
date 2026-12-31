from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any, Awaitable, Callable, TypedDict

from studio_engine.agent.critic import critique_verification
from studio_engine.agent.supervisor import supervise
from studio_engine.agent.edit_intent import history_context
from studio_engine.editor_contracts import introduced_findings
from studio_engine.agent.debugger import analyze_failure
from studio_engine.agent.planner import Plan, detect_repo_injection, plan_task
from studio_engine.agent.project_intel import build_engineering_playbook
from studio_engine.agent.tools.executor import TOOL_SCHEMAS, execute_tool, parse_small_model_tool_calls
from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.agent.verifier import run_verification
from studio_engine.db.models import StudioAgentCheckpoint, StudioWorkspace, utcnow
from studio_engine.llm.gateway import LlmGateway, LlmGatewayError
from studio_engine.memory.service import build_memory_context, write_memory_after_commit
from studio_engine.modes.classifier import classify_intent
from studio_engine.modes.transitions import FILE_READ_TOOLS, PATCH_TOOLS, allowed_tools_for_mode, is_read_only_mode, mode_requires_verification
from studio_engine.observability.metrics import AGENT_TASK_DURATION
from studio_engine.observability.tracing import trace_span
from studio_engine.retrieval.hybrid import RunIndex
from studio_engine.security.secret_redactor import redact_value, sanitize_terminal_output
from studio_engine.workspace.manager import commit_workspace_files
from studio_engine.workspace.policy import autonomy

MAX_READ_ONLY_TOOL_TURNS = 4
MAX_PLAN_TOOL_TURNS = 5


def _tool_schemas_for_mode(mode: str) -> list[dict[str, Any]]:
    allowed = allowed_tools_for_mode(mode)
    return [schema for schema in TOOL_SCHEMAS if schema.get("name") in allowed]


def _extract_tool_calls(response: Any) -> tuple[list[dict[str, Any]], bool]:
    native_calls: list[dict[str, Any]] = []
    for index, tc in enumerate(getattr(response, "tool_calls", None) or []):
        fn = tc.get("function") if isinstance(tc, dict) else getattr(tc, "function", None)
        name = fn.get("name") if isinstance(fn, dict) else getattr(fn, "name", None)
        raw_args = fn.get("arguments") if isinstance(fn, dict) else getattr(fn, "arguments", "{}")
        if not name:
            continue
        if isinstance(raw_args, str):
            try:
                args = json.loads(raw_args) if raw_args.strip() else {}
            except json.JSONDecodeError:
                args = {}
        elif isinstance(raw_args, dict):
            args = raw_args
        else:
            args = {}
        tc_id = (tc.get("id") if isinstance(tc, dict) else getattr(tc, "id", None)) or f"call_{index}"
        native_calls.append({"id": str(tc_id), "tool": str(name), "arguments": args if isinstance(args, dict) else {}, "raw": tc})
    if native_calls:
        return native_calls, True
    parsed = parse_small_model_tool_calls(getattr(response, "text", "") or "")
    return [{"id": f"json_{idx}", "tool": item["tool"], "arguments": item.get("arguments") or {}, "raw": None} for idx, item in enumerate(parsed)], False


def _build_repo_context(runtime: ToolRuntime, chunks: list[Any], *, max_chars: int = 16000) -> str:
    visible = runtime.visible_files()
    manifest_lines = [f"- {path} ({len(content.encode('utf-8'))} bytes)" for path, content in sorted(visible.items())[:200]]
    parts = [f"Workspace files ({len(visible)} visible, secrets excluded):\n" + ("\n".join(manifest_lines) if manifest_lines else "(empty)")]
    budget = max(2000, max_chars - len(parts[0]))
    used = 0
    snippets: list[str] = []
    seen: set[str] = set()
    for chunk in chunks:
        path = getattr(chunk, "file_path", None)
        content = getattr(chunk, "content", None)
        if not path or path not in visible or not content:
            continue
        # Never dump raw minified JS/CSS bundles into initial prompt context — saves tokens
        # and avoids upstream WAF 403 blocks on minified JS patterns. Use grep/read_file on demand.
        if path.lower().endswith((".mjs", ".min.js", ".min.css")):
            continue
        key = f"{path}:{getattr(chunk, 'start_line', 0)}"
        if key in seen:
            continue
        seen.add(key)
        text = str(content)
        if len(text) > 3500:
            text = text[:3500] + "\n... [truncated]"
        block = f"### {path} (lines {getattr(chunk, 'start_line', 1)}-{getattr(chunk, 'end_line', 1)})\n{text}"
        if used + len(block) > budget:
            break
        snippets.append(block)
        used += len(block)
    if snippets:
        parts.append("Retrieved file contents:\n" + "\n\n".join(snippets))
    return "\n\n".join(parts)


def _expected_for_llm_plan(prompt: str) -> dict[str, Any]:
    text = str(prompt or "")
    seen_texts: set[str] = set()
    seen_forbidden: set[str] = set()
    texts: list[str] = []
    forbidden: list[str] = []
    pair_pattern = re.compile(
        r'(?:replace|change|rename|swap|turn)\s+(?:the\s+|all\s+)?["“]([^"”]{2,240})["”]\s+(?:with|to|into|for)\s+["“]([^"”]{2,240})["”]',
        flags=re.IGNORECASE,
    )
    file_ext_re = re.compile(r"\.(?:html?|css|m?js|jsx|tsx?|json|py|sql|md|svg|png|jpe?g|webp)$", re.I)

    def _is_skippable(q: str) -> bool:
        return len(q) < 4 or bool(file_ext_re.search(q)) or "/" in q or "\\" in q

    for match in pair_pattern.finditer(text):
        old_q = match.group(1).strip()
        new_q = match.group(2).strip()
        if not _is_skippable(old_q):
            old_key = old_q.lower()
            if old_key not in seen_forbidden:
                seen_forbidden.add(old_key)
                forbidden.append(old_q)
        if not _is_skippable(new_q):
            new_key = new_q.lower()
            if new_key not in seen_texts and new_key not in seen_forbidden:
                seen_texts.add(new_key)
                texts.append(new_q)

    # Also capture standalone quoted targets that are not already classified as OLD/replaced text.
    if not pair_pattern.search(text):
        for raw in re.findall(r'["“]([^"”]{4,120})["”]', text):
            q = raw.strip()
            if _is_skippable(q):
                continue
            key = q.lower()
            if key in seen_texts or key in seen_forbidden:
                continue
            seen_texts.add(key)
            texts.append(q)

    out: dict[str, Any] = {"changed_required": True, "kind": "llm"}
    if texts:
        out["texts"] = texts[:12]
    if forbidden:
        out["forbidden_texts"] = forbidden[:12]
    return out


def _compact_tool_result(result: dict[str, Any], max_chars: int = 8000) -> str:
    encoded = json.dumps(redact_value(result), ensure_ascii=False, default=str)
    if len(encoded) > max_chars:
        return encoded[:max_chars] + "... [truncated]"
    return encoded


class AgentGraphState(TypedDict, total=False):
    user_message: str
    workspace_id: str
    conversation_id: str
    mode: str
    task_id: str
    org_id: str
    project_id: str
    locked_mode: str | None
    retrieved_context: dict
    memory_context: dict
    conversation_history: list
    workspace_files: list
    last_build_status: str
    plan: dict | None
    plan_approved: bool
    current_step: int
    max_steps: int
    tool_calls_history: list
    tool_calls: list
    pending_tool_call: dict | None
    tool_results: list
    verification_checks: list
    verification_passed: bool
    verification: dict
    review_findings: list[dict]
    retry_count: int
    max_retries: int
    failure_reason: str | None
    final_summary: str | None
    files_changed: list
    tokens_used: int
    cost_usd: float
    mode_result: dict
    model_profile: str
    model_id: str
    runtime_files: dict
    original_files: dict
    changed_paths: list
    screenshots: list
    console_errors: list
    build_log: str
    preview_path: str
    summary_payload: dict
    status: str
    stages: list
    recovered: bool
    error_code: str | None
    clarification: str | None
    edits_remaining: int | None
    commit_revision: str | None


EventCallback = Callable[[str, dict[str, Any]], Awaitable[None]]
StageCallback = Callable[[dict[str, Any]], Awaitable[None]]


def _runtime_from_state(state: AgentGraphState, sandbox_manager: Any = None) -> ToolRuntime:
    runtime = ToolRuntime(
        workspace_id=state.get("workspace_id", ""),
        org_id=state.get("org_id", ""),
        project_id=state.get("project_id", ""),
        mode=state.get("mode", "chat"),
        files=dict(state.get("runtime_files") or {}),
        original_files=dict(state.get("original_files") or {}),
        changed_paths=list(state.get("changed_paths") or []),
        sandbox_manager=sandbox_manager,
        tool_calls=list(state.get("tool_calls_history") or []),
        screenshots=list(state.get("screenshots") or []),
        console_errors=list(state.get("console_errors") or []),
        build_log=state.get("build_log", ""),
        preview_path=state.get("preview_path", "/"),
    )
    runtime.deletion_allowed = bool((state.get("plan") or {}).get("expected", {}).get("allow_delete"))
    return runtime


def _write_runtime(state: AgentGraphState, runtime: ToolRuntime) -> None:
    state["runtime_files"] = dict(runtime.files)
    state["changed_paths"] = list(runtime.changed_paths)
    state["tool_calls_history"] = list(runtime.tool_calls)
    state["screenshots"] = list(runtime.screenshots)
    state["console_errors"] = list(runtime.console_errors)
    state["build_log"] = runtime.build_log
    state["preview_path"] = runtime.preview_path


def _summary_for_plan(prompt: str, plan: dict, verification: dict, changed_paths: list[str]) -> str:
    expected = plan.get("expected") or {}
    kind = expected.get("kind")
    count = len(changed_paths)
    checks = verification.get("checks") or {}
    if kind == "rename":
        base = f"Renamed {expected.get('old_text')} to {expected.get('new_text')} in {count} file{'s' if count != 1 else ''} and updated the site title."
    elif kind == "color":
        target = expected.get("target", "background")
        base = f"Changed the {target} to {expected.get('color_name') or expected.get('color')} across {count} file{'s' if count != 1 else ''}."
    elif kind == "about":
        base = "Added an accessible About section and linked it into the project entry page."
    elif kind == "click":
        base = "Wired the header button click handler and verified the interaction succeeds without console errors."
    elif kind == "text":
        base = f"Updated the headline copy in {count} file{'s' if count != 1 else ''}."
    elif kind == "llm":
        names = ", ".join(changed_paths[:4]) + (f" (+{count - 4} more)" if count > 4 else "")
        base = f"Applied your requested changes across {count} file{'s' if count != 1 else ''}" + (f" ({names})." if names else ".")
    else:
        base = f"Applied the requested change in {count} file{'s' if count != 1 else ''}."
    parts = [base]
    parts.append(f"Build {checks.get('build', 'skipped')}")
    tests = verification.get("tests") or {}
    if tests.get("tests_run", 0) > 0:
        parts.append(f"tests {checks.get('tests', 'skipped')}")
    else:
        parts.append(f"verification {checks.get('tests', 'skipped')}")
    if checks.get("dom_check") == "passed":
        parts.append("preview confirmed the updated content is visible")
    if checks.get("pixel_check") == "passed":
        parts.append("pixel check confirmed the requested color")
    if checks.get("click_check") == "passed":
        parts.append("click check passed")
    return ", ".join(parts) + "."


def _clarification_text() -> str:
    return "I want to make sure I understand correctly. Are you asking me to make this change, or do you want to discuss it? Tell me the exact change and I'll switch to Build mode."


class StudioAgentGraph:
    def __init__(
        self,
        session: Any,
        *,
        workspace: StudioWorkspace | None = None,
        sandbox_manager: Any = None,
        llm_gateway: LlmGateway | None = None,
        on_event: EventCallback | None = None,
        on_stage: StageCallback | None = None,
        run_id: str | None = None,
        edits_remaining: int | None = None,
        binding: Any = None,
        cancel_check: Callable[[], bool] | None = None,
    ):
        self.session = session
        self.workspace = workspace
        self.index = RunIndex()
        self.sandbox_manager = sandbox_manager
        self.llm_gateway = llm_gateway or (LlmGateway(session) if session is not None else None)
        self.on_event = on_event
        self.on_stage = on_stage
        self.run_id = run_id
        self.edits_remaining = edits_remaining
        self.binding = binding
        self.cancel_check = cancel_check
        self._compiled = None

    async def _emit(self, event: str, payload: dict[str, Any]) -> None:
        if self.on_event is not None:
            await self.on_event(event, redact_value(payload) if event in ("tool_call", "stage_progress", "error") else payload)

    async def _stage(self, state: AgentGraphState, stage: str, status: str, detail: str | None = None) -> None:
        stages = list(state.get("stages") or [])
        record = {"stage": stage, "status": status, "at": utcnow().isoformat(), **({"detail": detail} if detail else {})}
        existing = next((item for item in stages if item.get("stage") == stage), None)
        if existing:
            existing.update(record)
        else:
            stages.append(record)
        state["stages"] = stages
        if self.on_stage is not None:
            await self.on_stage(record)
        await self._emit("stage_progress", {"stage": stage, "status": status, **({"detail": detail} if detail else {})})

    async def _checkpoint(self, node: str, state: AgentGraphState) -> None:
        if self.session is None or not self.run_id:
            return
        snapshot = {key: value for key, value in state.items() if key not in ("runtime_files", "original_files")}
        self.session.add(StudioAgentCheckpoint(agent_run_id=self.run_id, node=node, step=int(state.get("current_step") or 0), state=redact_value(snapshot)))
        await self.session.flush()

    async def route_by_mode(self, state: AgentGraphState) -> dict[str, Any]:
        mode_result = state.get("mode_result") or {}
        if not mode_result:
            mode_result = classify_intent(state.get("user_message", ""), history=state.get("conversation_history"), locked_mode=state.get("locked_mode"))
        mode = str(mode_result.get("mode") or "chat")
        state["mode"] = mode
        state["mode_result"] = mode_result
        await self._stage(state, "routing", "completed", f"{mode} ({mode_result.get('confidence', 0):.2f})")
        await self._emit("mode_classified", {"mode": mode, "confidence": mode_result.get("confidence"), "reasoning": mode_result.get("reasoning"), "clarification_needed": mode_result.get("clarification_needed", False)})
        await self._checkpoint("route_by_mode", state)
        return {"mode": mode, "mode_result": mode_result, "stages": list(state.get("stages") or [])}

    async def read_only_node(self, state: AgentGraphState) -> dict[str, Any]:
        mode = state.get("mode", "chat")
        user_msg = str(state.get("user_message", "") or "").strip()
        is_short_greeting = mode == "chat" and len(user_msg.split()) <= 3 and user_msg.lower().rstrip("!.,?") in {"hi", "hii", "hiii", "hello", "hey", "yo", "sup", "thanks", "thank you", "ok", "okay", "gm", "good morning", "good evening"}
        runtime = _runtime_from_state(state, self.sandbox_manager)
        await self._stage(state, "reading", "running", "Retrieving relevant project context")
        retrieval_chunks: list[Any] = []
        if is_short_greeting:
            retrieval_files: list[dict[str, Any]] = []
            state["retrieved_context"] = {"files": [], "symbols": [], "dependencies": [], "strategy": "skipped_greeting"}
        else:
            retrieval = await asyncio.to_thread(self.index.retrieve, user_msg, dict(state.get("runtime_files") or {}), top_k=8, context_budget_tokens=12000)
            retrieval_files = retrieval.files
            retrieval_chunks = list(retrieval.chunks or [])
            state["retrieved_context"] = retrieval.to_dict(include_content=False)
        memory = await build_memory_context(self.session, workspace_id=state.get("workspace_id", ""), template_version_id=None, conversation_id=state.get("conversation_id"), query=user_msg, max_tokens=1500)
        state["memory_context"] = {"content": memory["content"]}
        await self._stage(state, "reading", "completed", f"{len(retrieval_files)} file(s) retrieved")
        if state.get("mode_result", {}).get("clarification_needed") and float(state.get("mode_result", {}).get("confidence", 0)) < 0.7:
            text = _clarification_text()
            await self._stage(state, "completed", "completed", "Clarification requested; no files changed")
            await self._emit("token", {"text": text})
            await self._emit("summary", {"summary": text, "status": "completed", "files_changed": [], "read_only": True})
            await self._checkpoint("read_only_node", state)
            return {"final_summary": text, "status": "completed", "verification": {"ok": True, "readOnly": True, "buildOk": None, "visionChecks": {"checked": False, "passed": True, "reasons": []}, "smokeTests": [], "domChecks": {"expectedTexts": [], "forbiddenTexts": [], "headerPassed": False, "aboutPresent": False, "background": {}}}, "verification_passed": True, "summary_payload": {"status": "completed", "summary": text, "files_changed": [], "read_only": True}, "clarification": text}

        profile_key = state.get("model_profile") or "chat"
        project_profile, playbook = build_engineering_playbook(runtime, mode)
        repo_context = _build_repo_context(runtime, retrieval_chunks, max_chars=16000)
        read_tools = _tool_schemas_for_mode(mode) if not is_short_greeting else []
        prompt_context = (
            f"{repo_context}\n\n"
            f"Memory context:\n{memory['content'][:2500]}\n"
            f"Conversation history (current request takes precedence): {history_context(state.get('conversation_history'))}"
        )
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": playbook},
            {"role": "user", "content": f"{prompt_context}\n\nUser message: {user_msg}"},
        ]
        text = ""
        token_input = 0
        token_output = 0
        cost = 0.0
        tool_findings: list[str] = []
        if self.llm_gateway is not None:
            try:
                max_turns = 1 if is_short_greeting else MAX_READ_ONLY_TOOL_TURNS
                for turn in range(max_turns):
                    is_last = turn == max_turns - 1
                    use_tools = read_tools if (read_tools and not is_last) else None
                    response = await self.llm_gateway.generate(
                        profile_key,
                        messages,
                        tools=use_tools,
                        mode=mode,
                        workspace_id=state.get("workspace_id"),
                        agent_run_id=self.run_id,
                    )
                    token_input += response.token_input
                    token_output += response.token_output
                    cost += response.cost_usd
                    calls, is_native = _extract_tool_calls(response) if use_tools else ([], False)
                    calls = [c for c in calls if c["tool"] in FILE_READ_TOOLS]
                    if not calls:
                        text = response.text
                        break
                    if is_native:
                        messages.append({"role": "assistant", "content": response.text or "", "tool_calls": [c["raw"] for c in calls if c.get("raw") is not None]})
                    else:
                        messages.append({"role": "assistant", "content": response.text or ""})
                    non_native_results: list[str] = []
                    for call in calls:
                        started = time.perf_counter()
                        await self._stage(state, "reading", "running", f"{call['tool']}")
                        result = await execute_tool(runtime, call["tool"], call["arguments"])
                        await self._emit("tool_call", {"tool": call["tool"], "arguments": redact_value(call["arguments"]), "success": bool(result.get("ok")), "latency_ms": int((time.perf_counter() - started) * 1000), "error_code": result.get("error_code"), "summary": f"read-only {call['tool']}"})
                        compact = _compact_tool_result(result, max_chars=8000)
                        tool_findings.append(f"- `{call['tool']}`: {compact[:500]}")
                        if is_native:
                            messages.append({"role": "tool", "tool_call_id": call["id"], "name": call["tool"], "content": compact})
                        else:
                            non_native_results.append(f"[{call['tool']}] {compact}")
                    if non_native_results:
                        messages.append({"role": "user", "content": "Tool results:\n" + "\n".join(non_native_results) + "\nNow answer the user accurately based on these results."})
                if not text:
                    messages.append({"role": "user", "content": "Now provide a clear final answer summarizing what you found from the tool results above. Do not call any more tools."})
                    summary_resp = await self.llm_gateway.generate(
                        profile_key,
                        messages,
                        tools=None,
                        mode=mode,
                        workspace_id=state.get("workspace_id"),
                        agent_run_id=self.run_id,
                    )
                    token_input += summary_resp.token_input
                    token_output += summary_resp.token_output
                    cost += summary_resp.cost_usd
                    text = summary_resp.text
                if text:
                    for piece in text.split(" "):
                        await self._emit("token", {"text": piece + " "})
            except LlmGatewayError as exc:
                if tool_findings:
                    text = (
                        f"The model hit a transient limit (`{exc.code}`), so here are the verified facts I already retrieved from your workspace (no files changed):\n\n"
                        f"{project_profile.summary_text()}\n\n"
                        f"**Tool findings:**\n" + "\n".join(tool_findings[:6])
                    )
                else:
                    text = "I could not reach the configured model right now. No files were changed."
                    await self._emit("error", {"code": exc.code, "message": str(exc)[:200]})
        _write_runtime(state, runtime)
        if not text:
            text = "I understand. No files were changed by this message."
        await self._stage(state, "completed", "completed", "Read-only response complete")
        await self._emit("summary", {"summary": text, "status": "completed", "files_changed": [], "read_only": True, "verification": {"read_only": True}})
        await self._checkpoint("read_only_node", state)
        return {
            "final_summary": text,
            "status": "completed",
            "tool_calls_history": list(runtime.tool_calls),
            "tokens_used": int(state.get("tokens_used") or 0) + token_input + token_output,
            "cost_usd": float(state.get("cost_usd") or 0) + cost,
            "verification": {"ok": True, "readOnly": True, "buildOk": None, "visionChecks": {"checked": False, "passed": True, "reasons": []}, "smokeTests": [], "domChecks": {"expectedTexts": [], "forbiddenTexts": [], "headerPassed": False, "aboutPresent": False, "background": {}}},
            "verification_passed": True,
            "summary_payload": {"status": "completed", "summary": text, "files_changed": [], "read_only": True},
            "stages": list(state.get("stages") or []),
        }

    async def _run_llm_plan_loop(
        self,
        state: AgentGraphState,
        runtime: ToolRuntime,
        *,
        mode: str,
        chunks: list[Any],
        memory_content: str,
        plan_hints: list[str] | None = None,
        feedback: str | None = None,
    ) -> tuple[list[dict[str, Any]], str | None]:
        if self.llm_gateway is None:
            return [], None
        profile_key = state.get("model_profile") or "coding"
        mode_tools = _tool_schemas_for_mode(mode)
        allowed_names = allowed_tools_for_mode(mode)
        project_profile, playbook = build_engineering_playbook(runtime, mode)
        # On source-less Framer static exports, hide run_terminal during planning so the LLM uses
        # fast built-in grep/read_file/write_patch instead of wasting turns on denied shell pipes.
        if project_profile.is_framer_export and not project_profile.has_source_tree:
            mode_tools = [t for t in mode_tools if t.get("name") != "run_terminal"]
        patch_only_tools = [t for t in mode_tools if t.get("name") in PATCH_TOOLS]
        repo_context = _build_repo_context(runtime, chunks, max_chars=22000)
        user_sections = [
            repo_context,
            f"Memory context:\n{memory_content[:2000]}",
            f"History (current request takes precedence): {history_context(state.get('conversation_history'))}",
        ]
        if feedback:
            user_sections.append(f"Previous failure / verification feedback (fix this root cause):\n{feedback}")
        if plan_hints:
            user_sections.append(f"Optional hints (ignore if inaccurate): {plan_hints}")
        user_sections.append(f"User request: {state.get('user_message', '')}")
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": playbook},
            {"role": "user", "content": "\n\n".join(user_sections)},
        ]
        planned_actions: list[dict[str, Any]] = []
        llm_error: str | None = None
        try:
            for turn_idx in range(MAX_PLAN_TOOL_TURNS):
                if not planned_actions and turn_idx == MAX_PLAN_TOOL_TURNS - 3:
                    messages.append({
                        "role": "user",
                        "content": "You have finished exploring. Emit ALL required write_patch / write_file / create_file tool calls NOW in one batch covering every matching file (both HTML and JS bundles if applicable).",
                    })
                turn_tools = patch_only_tools if (not planned_actions and patch_only_tools and turn_idx == MAX_PLAN_TOOL_TURNS - 1) else mode_tools
                response = await self.llm_gateway.generate(
                    profile_key,
                    messages,
                    tools=turn_tools,
                    mode=mode,
                    workspace_id=state.get("workspace_id"),
                    agent_run_id=self.run_id,
                )
                state["tokens_used"] = int(state.get("tokens_used") or 0) + response.token_input + response.token_output
                state["cost_usd"] = float(state.get("cost_usd") or 0) + response.cost_usd
                calls, is_native = _extract_tool_calls(response)
                calls = [c for c in calls if c["tool"] in allowed_names]
                if not calls:
                    break
                read_calls = [c for c in calls if c["tool"] not in PATCH_TOOLS]
                action_calls = [c for c in calls if c["tool"] in PATCH_TOOLS]
                for action in action_calls:
                    planned_actions.append({"tool": action["tool"], "arguments": action["arguments"]})
                # Only stop planning once actual file mutation tools (write_patch/write_file/create_file/delete_file) are queued
                # and the model has no further read/inspection/terminal calls to run.
                if not read_calls:
                    break
                if is_native:
                    messages.append({"role": "assistant", "content": response.text or "", "tool_calls": [c["raw"] for c in calls if c.get("raw") is not None]})
                else:
                    messages.append({"role": "assistant", "content": response.text or ""})
                non_native_results: list[str] = []
                for call in read_calls:
                    started = time.perf_counter()
                    result = await execute_tool(runtime, call["tool"], call["arguments"])
                    await self._emit("tool_call", {"tool": call["tool"], "arguments": redact_value(call["arguments"]), "success": bool(result.get("ok")), "latency_ms": int((time.perf_counter() - started) * 1000), "error_code": result.get("error_code"), "summary": f"plan {call['tool']}"})
                    compact = _compact_tool_result(result, max_chars=8000)
                    if is_native:
                        messages.append({"role": "tool", "tool_call_id": call["id"], "name": call["tool"], "content": compact})
                    else:
                        non_native_results.append(f"[{call['tool']}] {compact}")
                if is_native:
                    for action in action_calls:
                        messages.append({"role": "tool", "tool_call_id": action["id"], "name": action["tool"], "content": json.dumps({"ok": True, "queued": True})})
                elif non_native_results:
                    messages.append({"role": "user", "content": "Tool results:\n" + "\n".join(non_native_results) + "\nNow emit the exact edit/build tool calls (write_patch / write_file / create_file) to complete the user request."})
        except LlmGatewayError as exc:
            llm_error = exc.code
            from studio_engine.observability.logging import log_event
            log_event("studio.plan.llm_error", level="warn", profile=profile_key, mode=mode, error=exc.code)
        return planned_actions, llm_error

    async def plan_node(self, state: AgentGraphState) -> dict[str, Any]:
        mode = state.get("mode", "build")
        await self._stage(state, "context", "running", "Retrieving relevant files and memory")
        files = dict(state.get("runtime_files") or {})
        runtime = _runtime_from_state(state, self.sandbox_manager)
        retrieval = await asyncio.to_thread(self.index.retrieve, state.get("user_message", ""), files, top_k=12, context_budget_tokens=16000)
        inspection = detect_repo_injection(files)
        state["retrieved_context"] = {**retrieval.to_dict(include_content=False), "injection_scan": inspection}
        if inspection.get("suspicious"):
            await self._emit("security_event", {"type": "prompt_injection_detected", "count": len(inspection.get("matches", [])), "paths": [item.get("path") for item in inspection.get("matches", [])[:3]]})
        memory = await build_memory_context(self.session, workspace_id=state.get("workspace_id", ""), template_version_id=None, conversation_id=state.get("conversation_id"), query=state.get("user_message", ""), max_tokens=2000)
        state["memory_context"] = {"content": memory["content"]}
        await self._stage(state, "context", "completed", f"{len(retrieval.files)} file(s) retrieved")
        await self._stage(state, "planning", "running")
        feedback = None
        if state.get("verification") and not state.get("verification_passed"):
            feedback = critique_verification(state.get("user_message", ""), state.get("verification") or {})
        plan: Plan = plan_task(state.get("user_message", ""), files, mode=mode, feedback=feedback, history=state.get("conversation_history"), attempt=int(state.get("retry_count") or 0))
        plan_payload = plan.to_dict()
        planned_actions, _llm_err = await self._run_llm_plan_loop(
            state,
            runtime,
            mode=mode,
            chunks=list(retrieval.chunks or []),
            memory_content=memory["content"],
            plan_hints=plan_payload.get("steps"),
            feedback=feedback,
        )
        if planned_actions:
            plan_payload["tool_calls"] = planned_actions
            plan_payload["source"] = "llm"
            plan_payload["expected"] = _expected_for_llm_plan(str(state.get("user_message") or ""))
        _write_runtime(state, runtime)
        plan_payload['jobs'] = supervise(plan_payload['tool_calls'], int(state.get('max_steps') or 20))
        state["plan"] = plan_payload
        state["current_step"] = 0
        state["pending_tool_call"] = None
        await self._stage(state, "planning", "completed", f"{len(plan_payload['tool_calls'])} tool call(s) planned")
        await self._emit("stage_start", {"stage": "planning", "detail": plan_payload["goal"]})
        await self._checkpoint("plan_node", state)
        return {"plan": plan_payload, "current_step": 0, "pending_tool_call": None, "tool_results": [], "tool_calls_history": list(runtime.tool_calls), "stages": list(state.get("stages") or []), "retrieved_context": state.get("retrieved_context"), "memory_context": state.get("memory_context"), **({"tokens_used": state.get("tokens_used"), "cost_usd": state.get("cost_usd")} if state.get("tokens_used") is not None else {})}

    async def select_tool_node(self, state: AgentGraphState) -> dict[str, Any]:
        if self.cancel_check is not None and self.cancel_check():
            state["error_code"] = "STUDIO_CANCELLED"
            return {"pending_tool_call": None, "error_code": "STUDIO_CANCELLED", "stages": list(state.get("stages") or [])}
        plan = state.get("plan") or {}
        calls = list(plan.get("tool_calls") or [])
        step = int(state.get("current_step") or 0)
        if len(calls) > int(state.get("max_steps") or 20):
            raise ValueError('Plan exceeds the task step limit; refusing partial execution.')
        if step >= len(calls):
            return {"pending_tool_call": None, "current_step": step, "stages": list(state.get("stages") or [])}
        call = calls[step]
        jobs = plan.get('jobs') or supervise(calls, int(state.get('max_steps') or 20))
        job = jobs[step]
        completed = {result['step'] for result in state.get('tool_results') or [] if result.get('ok')}
        if not completed.issuperset(job['depends_on']):
            raise ValueError('Blocked by an incomplete prerequisite')
        await self._emit('stage_progress', {'stage': job['role'], 'status': 'running', 'step': step + 1, 'total': len(jobs)})
        pending = {"tool": call.get("tool"), "arguments": call.get("arguments") or {}, "step": step}
        await self._stage(state, "editing" if pending["tool"] in ("write_patch", "write_file", "create_file", "delete_file") else "reading", "running", f"{pending['tool']} (step {step + 1} of {len(calls)})")
        return {"pending_tool_call": pending, "stages": list(state.get("stages") or [])}

    async def execute_tool_node(self, state: AgentGraphState) -> dict[str, Any]:
        pending = state.get("pending_tool_call") or {}
        if not pending:
            return {"stages": list(state.get("stages") or [])}
        runtime = _runtime_from_state(state, self.sandbox_manager)
        runtime.binding = self.binding
        if self.binding is not None:
            runtime.sandbox_id = self.binding.provider_sandbox_id
        started = time.perf_counter()
        try:
            result = await execute_tool(runtime, str(pending.get("tool")), dict(pending.get("arguments") or {}))
        except Exception as exc:
            if type(exc).__name__ == "SandboxUnavailableError":
                state["failure_reason"] = str(exc)
                state["error_code"] = "SANDBOX_UNAVAILABLE"
                return {"failure_reason": str(exc), "error_code": "SANDBOX_UNAVAILABLE", "status": "failed", "stages": list(state.get("stages") or [])}
            raise
        if runtime.binding is not None:
            self.binding = runtime.binding
        _write_runtime(state, runtime)
        result_summary = {key: value for key, value in result.items() if key not in ("content", "files", "matches", "outline", "symbols", "elements", "samples")}
        raw_args = dict(pending.get("arguments") or {})
        safe_args = {key: (f"{len(str(value))} chars" if key in ("content", "search", "replace", "html", "text") else value) for key, value in raw_args.items() if key not in ("content", "search", "replace", "html", "text")}
        await self._emit("tool_call", {"tool": pending.get("tool"), "arguments": safe_args, "success": bool(result.get("ok")), "latency_ms": int((time.perf_counter() - started) * 1000), "error_code": result.get("error_code"), "summary": str(result_summary)[:300]})
        record = {"step": int(state.get("current_step") or 0), "tool": pending.get("tool"), "ok": bool(result.get("ok")), "error_code": result.get("error_code"), "result": result_summary}
        results = list(state.get("tool_results") or [])
        results.append(record)
        if not result.get("ok") and result.get("error_code") in ("PATCH_FAILED", "PATCH_NOT_FOUND", "READ_BEFORE_WRITE_REQUIRED", "VALIDATION_ERROR"):
            state["failure_reason"] = str(result.get("error") or "Tool call failed")
            state["error_code"] = str(result.get("error_code"))
        if result.get("recovered"):
            state["recovered"] = True
        return {"pending_tool_call": None, "tool_results": results, "tool_calls_history": list(runtime.tool_calls), "runtime_files": dict(runtime.files), "changed_paths": list(runtime.changed_paths), "screenshots": list(runtime.screenshots), "console_errors": list(runtime.console_errors), "build_log": runtime.build_log, "preview_path": runtime.preview_path, "failure_reason": state.get("failure_reason"), "error_code": state.get("error_code"), "recovered": bool(state.get("recovered")), "stages": list(state.get("stages") or []), **({"tool_calls": list(runtime.tool_calls)} if False else {})}

    async def observe_node(self, state: AgentGraphState) -> dict[str, Any]:
        step = int(state.get("current_step") or 0)
        results = list(state.get("tool_results") or [])
        latest = results[-1] if results else {}
        if not latest.get("ok") and latest.get("error_code") in ("PATCH_FAILED", "PATCH_NOT_FOUND", "READ_BEFORE_WRITE_REQUIRED", "VALIDATION_ERROR"):
            await self._stage(state, "retrying", "failed", str(latest.get("error_code")))
            return {"current_step": step + 1, "stages": list(state.get("stages") or [])}
        await self._checkpoint("observe_node", state)
        return {"current_step": step + 1, "stages": list(state.get("stages") or [])}

    async def review_node(self, state: AgentGraphState) -> dict[str, Any]:
        original = state.get('original_files') or {}
        files = state.get('runtime_files') or {}
        paths = list(state.get('changed_paths') or [])
        await self._stage(state, 'review', 'running', 'Checking changed files before verification')

        def quality():
            findings = []
            for path in paths:
                if path not in files or files[path] == original.get(path):
                    continue
                text = files[path]
                if re.search(r'(?m)^(<<<<<<< |>>>>>>> )', text):
                    findings.append({'file': path, 'message': 'Unresolved merge markers'})
                if path.endswith('.json'):
                    try:
                        json.loads(text)
                    except ValueError:
                        findings.append({'file': path, 'message': 'Malformed JSON'})
            return findings

        security, issues = await asyncio.gather(asyncio.to_thread(introduced_findings, original, files, paths),
                                                asyncio.to_thread(quality))
        findings = (security + issues)[:20]
        await self._stage(state, 'review', 'failed' if findings else 'completed', f'{len(findings)} blocking findings')
        await self._checkpoint('review_node', {**state, 'review_findings': findings})
        return {'review_findings': findings, 'stages': list(state.get('stages') or [])}

    async def verify_node(self, state: AgentGraphState) -> dict[str, Any]:
        await self._stage(state, "verifying", "running", "Running build, tests, DOM, pixel and console checks")
        await self._emit("verification_start", {"checks": ["build", "tests", "dom", "pixel", "click", "console"]})
        runtime = _runtime_from_state(state, self.sandbox_manager)
        runtime.binding = self.binding
        if self.binding is not None:
            runtime.sandbox_id = self.binding.provider_sandbox_id
        runtime.metadata["last_screenshot"] = state.get("summary_payload", {}).get("last_screenshot")
        original = dict(state.get('original_files') or {})
        findings = state.get('review_findings')
        if findings is None:
            findings = introduced_findings(original, runtime.files, runtime.changed_paths)
        if findings:
            verification = {'ok': False, 'security': findings[:20], 'checks': ['security'],
                            'failedReasons': [f"{f['file']}: {f['message']}" for f in findings[:5]]}
            critical = sum(f.get('code') == 'SECURITY_CRITICAL' for f in findings)
            if critical:
                await self._emit('security_event', {'code': 'SECURITY_CRITICAL', 'count': critical})
        else:
            verification = await run_verification(runtime, prompt=state.get("user_message", ""), plan=state.get("plan") or {}, original_files=original)
        if runtime.binding is not None:
            self.binding = runtime.binding
        _write_runtime(state, runtime)
        passed = bool(verification.get("ok"))
        state["verification"] = verification
        state["verification_passed"] = passed
        await self._emit("verification_result", {"ok": passed, "checks": verification.get("checks"), "tests": verification.get("tests"), "failed_reasons": verification.get("failedReasons", []), "build": verification.get("buildOk"), "preview": verification.get("visionChecks", {}).get("passed")})
        if passed:
            await self._stage(state, "verifying", "completed", "All verification checks passed")
        else:
            await self._stage(state, "verifying", "failed", "; ".join((verification.get("failedReasons") or ["verification failed"])[:2]))
        await self._checkpoint("verify_node", state)
        return {"verification": verification, "verification_passed": passed, "runtime_files": dict(runtime.files), "changed_paths": list(runtime.changed_paths), "screenshots": list(runtime.screenshots), "console_errors": list(runtime.console_errors), "build_log": runtime.build_log, "stages": list(state.get("stages") or []), "last_build_status": "passed" if verification.get("buildOk") else "failed"}

    async def repair_node(self, state: AgentGraphState) -> dict[str, Any]:
        retries = int(state.get("retry_count") or 0)
        max_retries = int(state.get("max_retries") or 2)
        analysis = analyze_failure(state.get("verification") or {})
        if retries >= max_retries:
            reason = analysis["primary"]
            summary = f"I couldn't complete that change after {retries} repair attempt(s): {reason}"
            await self._stage(state, "completed", "failed", reason)
            await self._emit("summary", {"status": "failed", "summary": summary, "files_changed": [], "verification": state.get("verification")})
            await self._checkpoint("repair_node", state)
            return {"final_summary": summary, "status": "failed", "failure_reason": reason, "error_code": "VERIFICATION_FAILED", "summary_payload": {"status": "failed", "summary": summary, "files_changed": [], "verification": state.get("verification")}, "stages": list(state.get("stages") or [])}
        retries += 1
        await self._stage(state, "retrying", "running", f"Repair attempt {retries} of {max_retries}")
        # Do not keep unverified changes in the working set; repair from the last good canonical files.
        original = dict(state.get("original_files") or {})
        mode = state.get("mode", "build")
        feedback_parts = [critique_verification(state.get("user_message", ""), state.get("verification") or {})]
        if state.get("failure_reason"):
            feedback_parts.append(f"Tool error: {state.get('failure_reason')}")
        if state.get("build_log"):
            feedback_parts.append(f"Build log:\n{str(state.get('build_log'))[:1200]}")
        feedback = "\n".join(part for part in feedback_parts if part)
        plan = plan_task(state.get("user_message", ""), original, mode=mode, feedback=feedback, history=state.get("conversation_history"), attempt=retries)
        plan_payload = plan.to_dict()
        # Use the LLM to diagnose and repair its own edits before falling back to regex planner.
        repair_runtime = _runtime_from_state({**state, "runtime_files": original, "changed_paths": []}, self.sandbox_manager)
        retrieval = await asyncio.to_thread(self.index.retrieve, state.get("user_message", ""), original, top_k=10, context_budget_tokens=14000)
        repair_actions, _repair_err = await self._run_llm_plan_loop(
            state,
            repair_runtime,
            mode=mode,
            chunks=list(retrieval.chunks or []),
            memory_content=str((state.get("memory_context") or {}).get("content") or ""),
            feedback=feedback,
        )
        if repair_actions:
            plan_payload["tool_calls"] = repair_actions
            plan_payload["source"] = "llm"
            plan_payload["expected"] = _expected_for_llm_plan(str(state.get("user_message") or ""))
        plan_payload['jobs'] = supervise(plan_payload['tool_calls'], int(state.get('max_steps') or 20))
        await self._checkpoint("repair_node", {**state, 'plan': plan_payload})
        return {
            "retry_count": retries,
            "plan": plan_payload,
            "current_step": 0,
            "pending_tool_call": None,
            "runtime_files": original,
            "changed_paths": [],
            "tool_results": [],
            "tool_calls_history": [],
            "screenshots": [],
            "console_errors": [],
            "failure_reason": None,
            "error_code": None,
            "verification": {},
            "verification_passed": False,
            "stages": list(state.get("stages") or []),
        }

    async def commit_node(self, state: AgentGraphState) -> dict[str, Any]:
        if self.workspace is not None and autonomy(self.workspace.id) <= 2:
            message = 'Workspace policy changed. Review changes in Composer.'
            return {'status': 'failed', 'error_code': 'REVIEW_REQUIRED', 'final_summary': message,
                    'summary_payload': {'status': 'failed', 'summary': message, 'files_changed': []}}
        if self.cancel_check is not None and self.cancel_check():
            summary = "Run cancelled before changes were committed."
            await self._stage(state, "completed", "failed", summary)
            return {"final_summary": summary, "status": "cancelled", "error_code": "STUDIO_CANCELLED", "summary_payload": {"status": "cancelled", "summary": summary, "files_changed": [], "error_code": "STUDIO_CANCELLED"}, "stages": list(state.get("stages") or [])}
        await self._stage(state, "commit", "running", "Committing verified files to canonical workspace")
        files = dict(state.get("runtime_files") or {})
        changed_paths = list(state.get("changed_paths") or [])
        revision = None
        issues = introduced_findings(state.get('original_files') or {}, files, changed_paths)
        if issues:
            summary = 'Security review blocked the proposed changes.'
            await self._stage(state, 'commit', 'failed', summary)
            return {'status': 'failed', 'error_code': 'SECURITY_CRITICAL', 'final_summary': summary,
                    'summary_payload': {'status': 'failed', 'summary': summary, 'files_changed': [],
                                        'error_code': 'SECURITY_CRITICAL', 'findings': issues[:20]}}
        workspace = self.workspace
        if workspace is None and self.session is not None and state.get("project_id"):
            from studio_engine.workspace.manager import ensure_workspace
            workspace = await ensure_workspace(self.session, org_id=state.get("org_id", ""), project_id=state.get("project_id", ""), files=dict(state.get("original_files") or {}))
        if self.session is not None and workspace is not None:
            result = await commit_workspace_files(self.session, workspace, files, message=f"studio: {state.get('mode', 'build')} edit", changed_paths=changed_paths)
            revision = result.get("revision")
        verification = state.get("verification") or {}
        summary = _summary_for_plan(state.get("user_message", ""), state.get("plan") or {}, verification, changed_paths)
        if self.session is not None and workspace is not None:
            try:
                await write_memory_after_commit(self.session, workspace_id=workspace.id, conversation_id=state.get("conversation_id"), prompt=state.get("user_message", ""), changed_paths=changed_paths, summary=summary)
            except Exception:
                pass
        await self._stage(state, "commit", "completed", f"Revision {str(revision or 'local')[:12]}")
        await self._stage(state, "completed", "completed", "Done")
        payload = {
            "status": "completed",
            "summary": summary,
            "files_changed": changed_paths,
            "tests": verification.get("tests", {}),
            "verification": {
                "build": (verification.get("checks") or {}).get("build", "passed"),
                "tests": (verification.get("checks") or {}).get("tests", "skipped"),
                "dom_check": (verification.get("checks") or {}).get("dom_check", "skipped"),
                "pixel_check": (verification.get("checks") or {}).get("pixel_check", "skipped"),
                "click_check": (verification.get("checks") or {}).get("click_check", "skipped"),
                "console_errors": len(verification.get("consoleErrors") or []),
            },
            "edits_remaining": self.edits_remaining,
            "revision": revision,
            "recovered": bool(state.get("recovered")),
            "read_only": False,
        }
        await self._emit("committed", {"revision": revision, "files_changed": changed_paths, "edits_remaining": self.edits_remaining})
        await self._emit("summary", payload)
        await self._checkpoint("commit_node", state)
        return {"final_summary": summary, "status": "completed", "files_changed": changed_paths, "summary_payload": payload, "commit_revision": revision, "stages": list(state.get("stages") or [])}

    async def finalize_node(self, state: AgentGraphState) -> dict[str, Any]:
        if state.get("error_code") == "STUDIO_CANCELLED":
            status = "cancelled"
        else:
            status = state.get("status") or "completed"
            if status == "running":
                status = "completed" if state.get("final_summary") else "failed"
        verification = state.get("verification") or {}
        if status == "cancelled":
            summary = state.get("final_summary") or "Run cancelled before changes were committed."
            payload = state.get("summary_payload") or {"status": "cancelled", "summary": summary, "files_changed": [], "error_code": "STUDIO_CANCELLED"}
            await self._emit("summary", payload)
            return {"status": "cancelled", "final_summary": summary, "summary_payload": payload, "stages": list(state.get("stages") or []), "error_code": "STUDIO_CANCELLED"}
        if status == "failed" or not state.get("final_summary"):
            summary = state.get("final_summary") or (state.get("failure_reason") or "The task could not be completed.")
            payload = state.get("summary_payload") or {"status": "failed", "summary": summary, "files_changed": [], "verification": verification}
            await self._emit("summary", payload)
            return {"status": "failed", "final_summary": summary, "summary_payload": payload, "stages": list(state.get("stages") or [])}
        await self._checkpoint("finalize_node", state)
        return {"status": status, "stages": list(state.get("stages") or [])}

    def build(self):
        if self._compiled is not None:
            return self._compiled
        try:
            from langgraph.checkpoint.memory import MemorySaver
            from langgraph.graph import END, START, StateGraph
        except Exception:
            return None
        graph = StateGraph(AgentGraphState)
        graph.add_node("route_by_mode", self.route_by_mode)
        graph.add_node("read_only_node", self.read_only_node)
        graph.add_node("plan_node", self.plan_node)
        graph.add_node("select_tool_node", self.select_tool_node)
        graph.add_node("execute_tool_node", self.execute_tool_node)
        graph.add_node("observe_node", self.observe_node)
        graph.add_node("verify_node", self.verify_node)
        graph.add_node("review_node", self.review_node)
        graph.add_edge("review_node", "verify_node")
        graph.add_node("repair_node", self.repair_node)
        graph.add_node("commit_node", self.commit_node)
        graph.add_node("finalize_node", self.finalize_node)
        graph.add_edge(START, "route_by_mode")
        graph.add_conditional_edges("route_by_mode", lambda state: "read_only_node" if is_read_only_mode(state.get("mode", "chat")) else "plan_node", {"read_only_node": "read_only_node", "plan_node": "plan_node"})
        graph.add_edge("read_only_node", "finalize_node")
        graph.add_edge("plan_node", "select_tool_node")
        graph.add_conditional_edges(
            "select_tool_node",
            lambda state: "execute_tool_node" if state.get("pending_tool_call") else ("finalize_node" if state.get("error_code") == "STUDIO_CANCELLED" else "verify_node"),
            {"execute_tool_node": "execute_tool_node", "verify_node": "review_node", "finalize_node": "finalize_node"},
        )
        graph.add_edge("execute_tool_node", "observe_node")
        graph.add_conditional_edges(
            "observe_node",
            lambda state: "repair_node" if state.get("failure_reason") else ("finalize_node" if state.get("error_code") == "STUDIO_CANCELLED" else "select_tool_node"),
            {"repair_node": "repair_node", "select_tool_node": "select_tool_node", "finalize_node": "finalize_node"},
        )
        graph.add_conditional_edges(
            "verify_node",
            lambda state: "commit_node" if state.get("verification_passed") else "repair_node",
            {"commit_node": "commit_node", "repair_node": "repair_node"},
        )
        graph.add_conditional_edges(
            "repair_node",
            lambda state: "select_tool_node" if state.get("plan") and not state.get("final_summary") else "finalize_node",
            {"select_tool_node": "select_tool_node", "finalize_node": "finalize_node"},
        )
        graph.add_edge("commit_node", "finalize_node")
        graph.add_edge("finalize_node", END)
        self._compiled = graph.compile(checkpointer=MemorySaver())
        return self._compiled

    async def run(self, state: AgentGraphState, *, config: dict[str, Any] | None = None) -> AgentGraphState:
        started = time.perf_counter()
        status = "failed"
        compiled = self.build()
        config = config or {"configurable": {"thread_id": state.get("task_id") or "studio-task"}}
        try:
            if compiled is not None:
                final_state = await compiled.ainvoke(state, config=config)
            else:
                final_state = await self._run_sequential(state)
            status = str(final_state.get("status") or "failed")
            AGENT_TASK_DURATION.labels(mode=str(final_state.get("mode") or "chat"), status=status).observe(time.perf_counter() - started)
            return final_state  # type: ignore[return-value]
        except Exception as exc:
            if type(exc).__name__ == "SandboxUnavailableError":
                state["status"] = "failed"
                state["error_code"] = "SANDBOX_UNAVAILABLE"
                state["failure_reason"] = str(exc)
                state["final_summary"] = str(exc)
                state["summary_payload"] = {"status": "failed", "summary": str(exc), "files_changed": [], "error_code": "SANDBOX_UNAVAILABLE"}
                await self._emit("error", {"code": "SANDBOX_UNAVAILABLE", "message": str(exc)})
                return state
            raise

    async def _run_sequential(self, state: AgentGraphState) -> AgentGraphState:
        updates = await self.route_by_mode(state)
        state.update(updates)
        if is_read_only_mode(state.get("mode", "chat")):
            state.update(await self.read_only_node(state))
            return await self.finalize_node(state)
        state.update(await self.plan_node(state))
        while True:
            state.update(await self.select_tool_node(state))
            if not state.get("pending_tool_call"):
                break
            state.update(await self.execute_tool_node(state))
            state.update(await self.observe_node(state))
            if state.get("failure_reason"):
                state.update(await self.repair_node(state))
                if state.get("final_summary"):
                    return await self.finalize_node(state)
        state.update(await self.review_node(state))
        state.update(await self.verify_node(state))
        if state.get("verification_passed"):
            state.update(await self.commit_node(state))
        else:
            state.update(await self.repair_node(state))
            if not state.get("final_summary"):
                return await self._run_sequential_after_repair(state)
        return await self.finalize_node(state)

    async def _run_sequential_after_repair(self, state: AgentGraphState) -> AgentGraphState:
        while True:
            state.update(await self.select_tool_node(state))
            if not state.get("pending_tool_call"):
                break
            state.update(await self.execute_tool_node(state))
            state.update(await self.observe_node(state))
        state.update(await self.review_node(state))
        state.update(await self.verify_node(state))
        if state.get("verification_passed"):
            state.update(await self.commit_node(state))
            return await self.finalize_node(state)
        state.update(await self.repair_node(state))
        if state.get("final_summary"):
            return await self.finalize_node(state)
        return await self._run_sequential_after_repair(state)


def build_agent_graph(session: Any, *, workspace: StudioWorkspace | None = None, sandbox_manager: Any = None, **kwargs: Any) -> StudioAgentGraph:
    return StudioAgentGraph(session, workspace=workspace, sandbox_manager=sandbox_manager, **kwargs)
