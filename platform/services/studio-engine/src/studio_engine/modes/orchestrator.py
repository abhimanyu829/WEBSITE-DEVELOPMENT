from __future__ import annotations

from typing import Any, Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.agent.service import run_studio_task
from studio_engine.modes.classifier import classify_intent


async def orchestrate_task(
    session: AsyncSession,
    *,
    org_id: str,
    user_id: str | None,
    project_id: str,
    message: str,
    mode: str = "auto",
    locked_mode: str | None = None,
    conversation_id: str | None = None,
    session_id: str | None = None,
    files: dict[str, str] | None = None,
    template_version_id: str | None = None,
    model_profile: str | None = None,
    model_config_id: str | None = None,
    edits_remaining: int | None = None,
    on_event: Callable[[str, dict[str, Any]], Awaitable[None]] | None = None,
    on_stage: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    history: list[dict] | None = None,
    task_id: str | None = None,
) -> dict[str, Any]:
    classification = classify_intent(message, history=history, locked_mode=locked_mode or (mode if mode not in ("auto", "", None) else None))
    return await run_studio_task(
        session,
        org_id=org_id,
        user_id=user_id,
        project_id=project_id,
        user_message=message,
        mode=mode,
        locked_mode=locked_mode,
        conversation_id=conversation_id,
        session_id=session_id,
        template_version_id=template_version_id,
        files=files,
        model_profile=model_profile,
        model_config_id=model_config_id,
        edits_remaining=edits_remaining,
        history=history,
        task_id=task_id,
        on_event=on_event,
        on_stage=on_stage,
    )


async def orchestrate_chat(session: AsyncSession, *, org_id: str, user_id: str | None, project_id: str, message: str, **kwargs: Any) -> dict[str, Any]:
    mode = kwargs.pop("mode", "chat")
    return await orchestrate_task(session, org_id=org_id, user_id=user_id, project_id=project_id, message=message, mode=mode if mode in ("chat", "explain", "review") else "chat", **kwargs)
