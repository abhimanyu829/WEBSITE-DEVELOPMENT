from __future__ import annotations

from typing import Any, Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.sandbox.binding_manager import SandboxBindingManager


async def with_sandbox_recovery(
    session: AsyncSession,
    *,
    workspace_id: str,
    org_id: str,
    project_id: str,
    canonical_files: dict[str, str],
    operation: Callable[[Any, bool], Awaitable[Any]],
    manager: SandboxBindingManager | None = None,
) -> dict:
    manager = manager or SandboxBindingManager(session)
    result, binding, recovered = await manager.with_recovery(workspace_id=workspace_id, org_id=org_id, project_id=project_id, canonical_files=canonical_files, operation=operation)
    return {"result": result, "binding_id": binding.id, "sandbox_id": binding.provider_sandbox_id, "recovered": recovered}
