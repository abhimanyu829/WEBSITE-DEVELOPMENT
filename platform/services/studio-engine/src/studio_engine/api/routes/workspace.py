from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from studio_engine.api.deps import AuthError, get_current_claims, require_project_access
from studio_engine.api.schemas import WorkspaceSyncRequest
from studio_engine.db.session import get_session_factory
from studio_engine.sandbox.binding_manager import SandboxBindingManager
from studio_engine.sandbox.providers.base import SandboxUnavailableError
from studio_engine.workspace.manager import ensure_workspace, get_workspace_by_project, read_canonical_files, sync_workspace_files, workspace_info

router = APIRouter()


@router.get("/workspace/{project_id}")
async def get_workspace(project_id: str, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=project_id, org_id=str(claims["org_id"]))
        if workspace is None:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Workspace not found."}}, status_code=404)
        info = await workspace_info(session, workspace)
        return {"workspace": info}


@router.post("/workspace/{project_id}/sync")
async def sync_workspace(project_id: str, input: WorkspaceSyncRequest, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=project_id, org_id=str(claims["org_id"]))
        if workspace is None:
            workspace = await ensure_workspace(session, org_id=str(claims["org_id"]), project_id=project_id, template_version_id=input.template_version_id, files=input.files or {})
        elif input.files is not None:
            await sync_workspace_files(session, workspace, input.files, message=input.message or "studio: BFF sync", index=True)
        await session.commit()
        files = await read_canonical_files(session, workspace.id)
        return {"workspace_id": workspace.id, "project_id": workspace.project_id, "files_synced": len(files), "revision": workspace.current_revision, "status": workspace.status}


@router.get("/workspace/{project_id}/health")
async def workspace_health(project_id: str, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=project_id, org_id=str(claims["org_id"]))
        if workspace is None:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Workspace not found."}}, status_code=404)
        manager = SandboxBindingManager(session)
        try:
            binding = await manager.get_or_provision(workspace_id=workspace.id, org_id=workspace.org_id, project_id=project_id, canonical_files=await read_canonical_files(session, workspace.id))
            await session.commit()
            sandbox = {"status": "ready" if binding.status == "ready" else "recovering", "provider": binding.provider_key, "sandbox_id": binding.provider_sandbox_id, "age_seconds": int((__import__("datetime").datetime.now(__import__("datetime").timezone.utc) - binding.created_at).total_seconds()) if binding.created_at else 0, "expires_at": binding.expires_at.isoformat() if binding.expires_at else None}
        except SandboxUnavailableError as exc:
            await session.rollback()
            sandbox = {"status": "failed", "provider": manager.provider.name, "error_code": exc.code, "retryable": True}
        files = await read_canonical_files(session, workspace.id)
        return {
            "workspace_id": workspace.id,
            "project_id": workspace.project_id,
            "sandbox": sandbox,
            "preview": {"status": "ready" if "index.html" in files else "recovering", "last_refresh_at": workspace.last_activity_at.isoformat() if workspace.last_activity_at else None},
            "git": {"status": "ready", "head_sha": workspace.current_revision},
            "dependencies": {"status": "installed" if "package.json" in files else "none", "manifest_hash": None},
            "files": len(files),
        }
