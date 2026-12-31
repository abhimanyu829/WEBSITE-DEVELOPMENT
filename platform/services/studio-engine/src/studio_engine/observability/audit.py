from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.observability.logging import log_event
from studio_engine.security.secret_redactor import redact_value


async def audit_event(
    session: AsyncSession | None,
    *,
    action: str,
    org_id: str | None,
    user_id: str | None,
    workspace_id: str | None = None,
    agent_run_id: str | None = None,
    metadata: dict[str, Any] | None = None,
    status: str = "ok",
) -> None:
    # Audit trail is always emitted to structured logs; database tool/run rows are persisted by repositories.
    log_event(
        "studio.audit",
        action=action,
        org_id=org_id,
        user_id=user_id,
        workspace_id=workspace_id,
        agent_run_id=agent_run_id,
        status=status,
        metadata=redact_value(metadata or {}),
    )
    if session is not None and action.startswith("studio."):
        try:
            from studio_engine.db.models import StudioToolCall
            if agent_run_id:
                session.add(StudioToolCall(agent_run_id=agent_run_id, tool_name=f"audit:{action}", input=redact_value(metadata or {}), output={"status": status}, success=status == "ok"))
        except Exception:
            pass
