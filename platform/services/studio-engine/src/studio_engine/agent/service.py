from __future__ import annotations

import time
import uuid
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.agent.graph import StudioAgentGraph
from studio_engine.agent.state import initial_state
from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.config import get_settings
from studio_engine.db.models import StudioAgentRun, StudioLlmUsageEvent, StudioToolCall, utcnow
from studio_engine.llm.gateway import LlmGateway
from studio_engine.llm.profiles import ensure_default_profiles, get_profile
from studio_engine.llm.router import profile_for_mode
from studio_engine.memory.service import build_memory_context
from studio_engine.modes.classifier import classify_intent
from studio_engine.observability.audit import audit_event
from studio_engine.observability.logging import log_event
from studio_engine.observability.tracing import trace_span
from studio_engine.sandbox.binding_manager import SandboxBindingManager
from studio_engine.sandbox.providers.base import SandboxUnavailableError
from studio_engine.workspace.manager import ensure_workspace, read_canonical_files, sync_workspace_files
from studio_engine.workspace.policy import autonomy
from studio_engine.workspace.manager import get_workspace_by_project

CANCELLED_TASKS: set[str] = set()
ACTIVE_TASKS: dict[str, dict[str, str]] = {}


def request_cancel(task_id: str, org_id: str) -> bool:
    info = ACTIVE_TASKS.get(task_id)
    if info and info.get("org_id") != org_id:
        return False
    CANCELLED_TASKS.add(task_id)
    if info:
        info["cancel_requested"] = "1"
    return True


def is_cancelled(task_id: str) -> bool:
    return task_id in CANCELLED_TASKS


def clear_task(task_id: str) -> None:
    CANCELLED_TASKS.discard(task_id)
    ACTIVE_TASKS.pop(task_id, None)


async def run_studio_task(
    session: AsyncSession,
    *,
    org_id: str,
    user_id: str | None,
    project_id: str,
    user_message: str,
    mode: str = "auto",
    locked_mode: str | None = None,
    conversation_id: str | None = None,
    session_id: str | None = None,
    template_version_id: str | None = None,
    files: dict[str, str] | None = None,
    model_profile: str | None = None,
    model_config_id: str | None = None,
    edits_remaining: int | None = None,
    history: list[dict] | None = None,
    task_id: str | None = None,
    on_event: Callable[[str, dict[str, Any]], Awaitable[None]] | None = None,
    on_stage: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
) -> dict[str, Any]:
    settings = get_settings()
    task_id = task_id or str(uuid.uuid4())
    conversation_id = conversation_id or str(uuid.uuid4())
    workspace = await get_workspace_by_project(session, project_id=project_id, org_id=org_id)
    if workspace is not None and autonomy(workspace.id) <= 2:
        requested = locked_mode or mode
        if requested not in ('chat', 'review', 'explain'):
            if requested in ('build', 'test', 'debug', 'terminal') or classify_intent(user_message, history=history)['mode'] not in ('chat', 'review', 'explain'):
                message = 'Workspace requires a proposal. Use Composer to review changes.'
                return {'mode': 'chat', 'status': 'completed', 'summary': message, 'files_changed': [], 'verification': {'readOnly': True}}
        files = None
    if workspace is None:
        workspace = await ensure_workspace(session, org_id=org_id, project_id=project_id, template_version_id=template_version_id, files=files or {})
    elif files is not None:
        await sync_workspace_files(session, workspace, files, message="studio: sync before task", index=True)
    canonical_files = await read_canonical_files(session, workspace.id)
    await ensure_default_profiles(session)

    requested_mode = (mode or "auto").lower()
    lock = locked_mode or (requested_mode if requested_mode in ("chat", "explain", "review", "build", "test", "debug", "terminal") else None)
    classification = classify_intent(user_message, history=history, locked_mode=lock)
    final_mode = classification["mode"]
    profile_key = model_profile or profile_for_mode(final_mode, complex_task=len(user_message) > 220 or "multi" in user_message.lower())
    profile = await get_profile(session, profile_key)
    model_id = profile.model_id if profile is not None else profile_key

    run = StudioAgentRun(
        org_id=org_id,
        project_id=project_id,
        workspace_id=workspace.id,
        conversation_id=conversation_id,
        user_message_id=str(uuid.uuid4()),
        session_id=session_id or conversation_id,
        user_id=user_id,
        model_id=model_id,
        model_profile=profile_key,
        model_provider=profile.provider if profile is not None else "local",
        user_prompt=user_message,
        mode=final_mode,
        mode_confidence=classification.get("confidence"),
        intent_signals=classification.get("intent_signals"),
        plan={},
        status="running",
        stages=[],
        tool_calls=[],
        verification={},
        token_usage={},
        summary=None,
        error=None,
        started_at=utcnow(),
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    session.add(run)
    await session.flush()
    run_id = run.id
    ACTIVE_TASKS[task_id] = {"run_id": run_id, "org_id": org_id, "project_id": project_id, "cancel_requested": "0"}

    await audit_event(session, action="studio.task.started", org_id=org_id, user_id=user_id, workspace_id=workspace.id, agent_run_id=run_id, metadata={"task_id": task_id, "mode": final_mode, "confidence": classification.get("confidence")})

    async def emit(event: str, payload: dict[str, Any]) -> None:
        if event == "tool_call":
            session.add(StudioToolCall(agent_run_id=run_id, tool_name=str(payload.get("tool") or "unknown"), input=payload.get("arguments") or {}, output={"summary": payload.get("summary"), "success": payload.get("success"), "error_code": payload.get("error_code")}, success=bool(payload.get("success")), error_code=payload.get("error_code"), latency_ms=payload.get("latency_ms"), created_at=utcnow()))
            run.tool_calls = [*(run.tool_calls or []), payload]
            run.updated_at = utcnow()
        elif event == "stage_progress":
            stages = list(run.stages or [])
            existing = next((item for item in stages if item.get("stage") == payload.get("stage")), None)
            record = {"stage": payload.get("stage"), "status": payload.get("status"), **({"detail": payload.get("detail")} if payload.get("detail") else {}), "at": utcnow().isoformat()}
            if existing:
                existing.update(record)
            else:
                stages.append(record)
            run.stages = stages
            run.updated_at = utcnow()
            if payload.get("stage") in ("routing", "planning", "editing", "verifying", "commit", "completed") and payload.get("status") == "running":
                run.status = "running"
        if on_event is not None:
            await on_event(event, payload)

    async def stage(record: dict[str, Any]) -> None:
        if on_stage is not None:
            await on_stage(record)

    binding = None
    sandbox_manager = None
    if final_mode not in ("chat", "explain", "review"):
        sandbox_manager = SandboxBindingManager(session)
        try:
            binding = await sandbox_manager.get_or_provision(workspace_id=workspace.id, org_id=org_id, project_id=project_id, canonical_files=canonical_files)
        except SandboxUnavailableError as exc:
            summary = str(exc)
            run.status = "failed"
            run.error = summary
            run.error_code = "SANDBOX_UNAVAILABLE"
            run.summary = summary
            run.completed_at = utcnow()
            run.updated_at = utcnow()
            payload = {"status": "failed", "summary": summary, "files_changed": [], "error_code": "SANDBOX_UNAVAILABLE", "run_id": run_id, "task_id": task_id}
            await emit("error", {"code": "SANDBOX_UNAVAILABLE", "message": summary})
            await emit("summary", payload)
            clear_task(task_id)
            return {**payload, "mode": final_mode, "mode_confidence": classification.get("confidence"), "intent_signals": classification.get("intent_signals"), "verification": {}, "stages": [], "tool_calls": [], "plan": {}, "tokens_used": 0, "cost_usd": 0.0, "recovered": False, "files": canonical_files}

    memory = await build_memory_context(session, workspace_id=workspace.id, template_version_id=workspace.template_version_id, conversation_id=conversation_id, query=user_message, max_tokens=1500)
    state = initial_state(
        user_message=user_message,
        workspace_id=workspace.id,
        conversation_id=conversation_id,
        mode=final_mode,
        task_id=task_id,
        org_id=org_id,
        project_id=project_id,
        files=canonical_files,
        locked_mode=lock,
        max_steps=settings.max_task_steps,
        max_retries=settings.max_repair_retries,
    )
    state["original_files"] = dict(canonical_files)
    state["runtime_files"] = dict(canonical_files)
    state["mode_result"] = classification
    state["model_profile"] = profile_key
    state["model_id"] = model_id
    state["conversation_history"] = list(history or [])
    state["memory_context"] = {"content": memory["content"]}
    state["plan"] = None
    state["status"] = "running"
    state["retry_count"] = 0
    state["max_retries"] = settings.max_repair_retries
    state["max_steps"] = settings.max_task_steps
    state["edits_remaining"] = edits_remaining
    state["stages"] = []

    graph = StudioAgentGraph(
        session,
        workspace=workspace,
        sandbox_manager=sandbox_manager,
        llm_gateway=LlmGateway(session),
        on_event=emit,
        on_stage=stage,
        run_id=run_id,
        edits_remaining=edits_remaining,
        binding=binding,
        cancel_check=lambda: is_cancelled(task_id),
    )
    started = time.perf_counter()
    with trace_span("studio.agent.task", mode=final_mode, workspace_id=workspace.id, task_id=task_id) as root_span:
        final_state = await graph.run(state, config={"configurable": {"thread_id": task_id}})
        root_span.attributes["status"] = final_state.get("status")
    duration_ms = int((time.perf_counter() - started) * 1000)
    status = str(final_state.get("status") or "failed")
    if status == "running":
        status = "completed" if final_state.get("verification_passed") else "failed"
    workspace_files = await read_canonical_files(session, workspace.id)
    verification = dict(final_state.get("verification") or {})
    summary_payload = dict(final_state.get("summary_payload") or {})
    summary_text = str(final_state.get("final_summary") or summary_payload.get("summary") or "")
    files_changed = list(final_state.get("files_changed") or final_state.get("changed_paths") or [])
    tokens_used = int(final_state.get("tokens_used") or 0)
    cost_usd = float(final_state.get("cost_usd") or 0.0)
    # Persist terminal state.
    run.mode = final_state.get("mode") or final_mode
    run.mode_confidence = (final_state.get("mode_result") or classification).get("confidence")
    run.intent_signals = final_state.get("mode_result") or classification.get("intent_signals")
    raw_plan = final_state.get("plan") or {}
    run.plan = {**raw_plan, "tool_calls": [{"tool": call.get("tool"), "arguments": {k: (f"{len(str(v))} chars" if k in ("content", "search", "replace", "html", "text") else v) for k, v in (call.get("arguments") or {}).items() if k not in ("content", "search", "replace", "html", "text")}} for call in raw_plan.get("tool_calls", []) if isinstance(call, dict)]} if isinstance(raw_plan, dict) else {}
    run.stages = final_state.get("stages") or []
    run.tool_calls = final_state.get("tool_calls_history") or []
    run.verification = verification
    usage_row = (
        await session.execute(
            select(
                func.coalesce(func.sum(StudioLlmUsageEvent.token_input), 0),
                func.coalesce(func.sum(StudioLlmUsageEvent.token_output), 0),
                func.coalesce(func.sum(StudioLlmUsageEvent.cost_usd), 0.0),
            ).where(StudioLlmUsageEvent.agent_run_id == run_id)
        )
    ).one()
    real_in = int(usage_row[0] or 0)
    real_out = int(usage_row[1] or 0)
    real_cost = float(usage_row[2] or 0.0)
    if real_in + real_out > 0:
        token_input = real_in
        token_output = real_out
        tokens_used = real_in + real_out
        cost_usd = real_cost
    else:
        token_input = int(final_state.get("token_input") or 0)
        token_output = int(final_state.get("token_output") or max(0, tokens_used - token_input))
    run.token_input = token_input
    run.token_output = token_output
    run.token_usage = {"input": token_input, "output": token_output, "cost": cost_usd, "total": tokens_used}
    run.cost_usd = cost_usd
    run.summary = summary_text[:8000] if summary_text else None
    run.status = "succeeded" if status == "completed" else "cancelled" if status == "cancelled" else "failed"
    run.error = None if status == "completed" else (final_state.get("failure_reason") or final_state.get("error_code") or summary_text[:500])
    run.error_code = final_state.get("error_code")
    run.completed_at = utcnow()
    run.updated_at = utcnow()
    await session.flush()
    await audit_event(session, action="studio.task.completed", org_id=org_id, user_id=user_id, workspace_id=workspace.id, agent_run_id=run_id, metadata={"task_id": task_id, "status": status, "mode": run.mode, "files_changed": files_changed, "duration_ms": duration_ms}, status="ok" if status == "completed" else "error")
    log_event("studio.task.finished", task_id=task_id, run_id=run_id, org_id=org_id, workspace_id=workspace.id, mode=run.mode, status=status, duration_ms=duration_ms, files_changed=len(files_changed))
    clear_task(task_id)
    return {
        "task_id": task_id,
        "run_id": run_id,
        "status": status,
        "summary": summary_text,
        "files_changed": files_changed,
        "verification": verification,
        "stages": run.stages,
        "tool_calls": run.tool_calls,
        "plan": run.plan,
        "mode": run.mode,
        "mode_confidence": classification.get("confidence"),
        "intent_signals": classification.get("intent_signals"),
        "model_profile": profile_key,
        "model_id": model_id,
        "tokens_used": tokens_used,
        "token_input": token_input,
        "token_output": token_output,
        "cost_usd": cost_usd,
        "recovered": bool(final_state.get("recovered")),
        "error_code": final_state.get("error_code"),
        "summary_payload": summary_payload,
        "files": workspace_files,
        "duration_ms": duration_ms,
        "revision": final_state.get("commit_revision") or workspace.current_revision,
        "edits_remaining": edits_remaining,
    }
