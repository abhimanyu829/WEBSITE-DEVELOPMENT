from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

from studio_engine.agent.tools.runtime import ToolRuntime

Mode = Literal["chat", "explain", "review", "build", "test", "debug", "terminal"]


def initial_state(
    *,
    user_message: str,
    workspace_id: str,
    conversation_id: str,
    mode: str,
    task_id: str,
    org_id: str,
    project_id: str,
    files: dict[str, str],
    locked_mode: str | None = None,
    max_steps: int = 20,
    max_retries: int = 2,
) -> dict[str, Any]:
    return {
        "user_message": user_message,
        "workspace_id": workspace_id,
        "conversation_id": conversation_id,
        "mode": mode,
        "task_id": task_id,
        "org_id": org_id,
        "project_id": project_id,
        "locked_mode": locked_mode,
        "retrieved_context": {},
        "conversation_history": [],
        "workspace_files": sorted(files.keys()),
        "last_build_status": "unknown",
        "plan": None,
        "plan_approved": True,
        "current_step": 0,
        "max_steps": max_steps,
        "tool_calls_history": [],
        "pending_tool_call": None,
        "tool_results": [],
        "verification_checks": [],
        "verification_passed": False,
        "retry_count": 0,
        "max_retries": max_retries,
        "failure_reason": None,
        "final_summary": None,
        "files_changed": [],
        "tokens_used": 0,
        "cost_usd": 0.0,
        "mode_result": {},
        "tool_calls": [],
        "verification": {},
        "runtime_files": dict(files),
        "summary_payload": {},
        "status": "pending",
        "stages": [],
        "recovered": False,
        "error_code": None,
        "model_profile": None,
        "model_id": None,
        "clarification": None,
    }
