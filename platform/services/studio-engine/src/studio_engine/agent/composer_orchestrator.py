from __future__ import annotations

import asyncio
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.agent import safe_apply as tx
from studio_engine.agent.composer import FileDraft, propose
from studio_engine.agent.edit_intent import history_context
from studio_engine.agent.graph import StudioAgentGraph
from studio_engine.agent.template_integrator import detect_template_kind, integrate_fullstack_into_template
from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.db.models import StudioAgentRun
from studio_engine.editor_contracts import parse_mentions
from studio_engine.memory.service import build_memory_context


async def load_recent_conversation_turns(
    session: AsyncSession | None,
    *,
    workspace_id: str,
    limit: int = 12,
) -> list[dict[str, str]]:
    """Load persisted recent turns from studio_agent_runs so Composer memory survives restarts."""
    if session is None or not workspace_id:
        return []
    rows = (
        await session.execute(
            select(StudioAgentRun)
            .where(StudioAgentRun.workspace_id == workspace_id)
            .order_by(StudioAgentRun.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()
    turns: list[dict[str, str]] = []
    for row in reversed(rows):
        if row.user_prompt:
            turns.append({"role": "user", "content": str(row.user_prompt)[:600]})
        if row.summary:
            turns.append({"role": "assistant", "content": str(row.summary)[:600]})
    return turns


def resolve_context_scope(files: dict[str, str], prompt: str) -> tuple[dict[str, str], list[str]]:
    """Expand @file:/@folder:/@symbol: mentions into explicit scope without hiding missing targets."""
    mentions = parse_mentions(prompt)
    if not mentions:
        return dict(files), []
    warnings: list[str] = []
    selected: dict[str, str] = {}
    has_filter = False
    for m in mentions:
        kind = m["kind"]
        target = m["target"]
        if kind == "codebase":
            return dict(files), []
        if kind == "file":
            has_filter = True
            if target in files:
                selected[target] = files[target]
            else:
                warnings.append(f"Missing @file:{target}")
        elif kind == "folder":
            has_filter = True
            prefix = target.rstrip("/") + "/"
            hits = {p: c for p, c in files.items() if p.startswith(prefix)}
            if hits:
                selected.update(hits)
            else:
                warnings.append(f"Empty @folder:{target}")
        elif kind == "symbol":
            has_filter = True
            pat = re.compile(r"\b" + re.escape(target) + r"\b")
            hits = {p: c for p, c in files.items() if pat.search(c)}
            if hits:
                selected.update(hits)
            else:
                warnings.append(f"Symbol not found: @symbol:{target}")
    if has_filter and selected:
        return selected, warnings
    return dict(files), warnings


def serialize_hunks(drafts: dict[str, FileDraft]) -> list[dict[str, Any]]:
    """Serialize structured hunks for hunk-level accept/reject/edit review in Composer UI."""
    output: list[dict[str, Any]] = []
    for path, draft in drafts.items():
        orig_lines = (draft.original or "").splitlines(keepends=True)
        hunk_items: list[dict[str, Any]] = []
        for idx, hunk in enumerate(draft.hunks):
            old_text = "".join(orig_lines[hunk.start:hunk.stop])
            hunk_items.append({
                "index": idx,
                "start": hunk.start,
                "stop": hunk.stop,
                "old_text": old_text,
                "new_text": hunk.replacement,
                "header": f"@@ -{hunk.start + 1},{max(0, hunk.stop - hunk.start)} +{hunk.start + 1},{len(hunk.replacement.splitlines())} @@",
            })
        output.append({
            "path": path,
            "diff": draft.diff,
            "delete": draft.delete,
            "hunk_count": len(draft.hunks),
            "hunks": hunk_items,
        })
    return output


def _is_fullstack_request(prompt: str) -> bool:
    lowered = prompt.lower()
    has_action = bool(re.search(r"\b(build|generate|create|scaffold|add|integrate)\b", lowered))
    has_stack = bool(
        re.search(r"\b(full[- ]?stack|auth|login|register|dashboard|crud|database|backend|api)\b", lowered)
        and re.search(r"\b(app|website|template|next\.?js|react|portal|saas|todo|task)\b", lowered)
    )
    return has_action and has_stack


async def compose_with_langgraph(
    session: AsyncSession | None,
    *,
    org_id: str,
    project_id: str,
    workspace_id: str,
    files: dict[str, str],
    prompt: str,
    conversation_id: str | None = None,
    client_history: list[dict[str, Any]] | None = None,
    integrate_template: bool = False,
    sandbox_manager: Any = None,
    max_steps: int = 16,
) -> dict[str, Any]:
    """Generate a non-committing multi-file Composer draft using LangGraph + persistent memory + optional direct template integration."""
    original = dict(files)
    scoped_files, mention_warnings = resolve_context_scope(original, prompt)
    persisted_turns = await load_recent_conversation_turns(session, workspace_id=workspace_id, limit=12)
    merged_history = [*persisted_turns, *(client_history or [])]
    compact_history = history_context(merged_history)
    memory_info = {"content": ""}
    if session is not None and workspace_id:
        memory_info = await build_memory_context(
            session,
            workspace_id=workspace_id,
            template_version_id=None,
            conversation_id=conversation_id,
            query=prompt,
            max_tokens=1600,
        )

    # Direct template integration for single-prompt full-stack apps (NO iframe wrappers!).
    if integrate_template or _is_fullstack_request(prompt):
        match = re.search(r'(?:named|called)\s+["\']([^"\']{2,60})["\']', prompt, flags=re.I)
        app_name = match.group(1).strip() if match else detect_template_kind(original).title
        integrated = integrate_fullstack_into_template(original, app_name, prompt[:240])
        changes = integrated["changes"]
        if len(changes) > 80:
            raise ValueError("Template integration exceeded file cap")
        safe_changes = {p: c for p, c in changes.items() if not tx.contains_secret(c)}
        drafts = propose(original, safe_changes)
        return {
            "source": "template-integrator",
            "strategy": integrated["strategy"],
            "template_kind": integrated["kind"],
            "iframe_used": False,
            "goal": f"Integrate full-stack features into {integrated['kind']} template",
            "steps": [
                f"Detected {integrated['kind']} template ({integrated['preserved_count']} existing files preserved)",
                f"Prepared {len(drafts)} non-conflicting full-stack file(s) with zero iframe wrapper",
            ],
            "tokens_used": 0,
            "memory_used": bool(memory_info.get("content")),
            "warnings": mention_warnings,
            "drafts": drafts,
        }

    # Execute LangGraph plan_node + select/execute/observe/review ONLY (never commit_node!).
    graph = StudioAgentGraph(session, sandbox_manager=sandbox_manager, run_id=None)
    state: dict[str, Any] = {
        "user_message": prompt,
        "workspace_id": workspace_id,
        "conversation_id": conversation_id or "",
        "mode": "build",
        "org_id": org_id,
        "project_id": project_id,
        "conversation_history": merged_history,
        "runtime_files": dict(original),
        "original_files": dict(original),
        "changed_paths": [],
        "max_steps": max_steps,
        "tool_calls_history": [],
        "tool_results": [],
        "stages": [],
        "tokens_used": 0,
        "cost_usd": 0.0,
    }
    plan_update = await graph.plan_node(state)
    state.update(plan_update)
    plan = dict(state.get("plan") or {})
    source = str(plan.get("source") or "deterministic")
    tool_calls = list(plan.get("tool_calls") or [])

    # Execute planned mutations strictly in-memory inside the draft runtime.
    steps_taken = 0
    while tool_calls and steps_taken < max_steps:
        sel = await graph.select_tool_node(state)
        state.update(sel)
        if not state.get("pending_tool_call"):
            break
        exe = await graph.execute_tool_node(state)
        state.update(exe)
        obs = await graph.observe_node(state)
        state.update(obs)
        steps_taken += 1
        if state.get("failure_reason"):
            mention_warnings.append(str(state.get("failure_reason"))[:200])
            break

    review = await graph.review_node(state)
    findings = list(review.get("review_findings") or [])
    changed_paths = list(state.get("changed_paths") or [])
    if len(changed_paths) > 50:
        changed_paths = changed_paths[:50]
        mention_warnings.append("Draft capped at 50 changed files.")
    runtime_files = state.get("runtime_files") or {}
    changes: dict[str, str | None] = {}
    for path in changed_paths:
        if path not in runtime_files:
            changes[path] = None
            continue
        text = runtime_files[path]
        if tx.contains_secret(text):
            mention_warnings.append(f"Excluded sensitive file: {path}")
            continue
        if scoped_files and len(scoped_files) < len(original) and path not in scoped_files and path in original:
            mention_warnings.append(f"Skipped out-of-scope file: {path}")
            continue
        changes[path] = text

    drafts = propose(original, changes)
    return {
        "source": source,
        "strategy": "langgraph-orchestrated",
        "template_kind": detect_template_kind(original).kind,
        "iframe_used": False,
        "goal": str(plan.get("goal") or prompt[:160]),
        "steps": list(plan.get("steps") or []),
        "tokens_used": int(state.get("tokens_used") or 0),
        "memory_used": bool(memory_info.get("content") or compact_history.get("prior_preferences")),
        "warnings": [*mention_warnings, *(f"{f.get('file')}: {f.get('message')}" for f in findings[:5])],
        "drafts": drafts,
    }

