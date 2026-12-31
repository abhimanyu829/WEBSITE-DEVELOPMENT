from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.db.models import StudioWorkspace, StudioWorkspaceFile, utcnow
from studio_engine.ingestion.service import IndexResult, reindex_workspace_files
from studio_engine.workspace.canonical_store import read_canonical_files, write_canonical_files
from studio_engine.workspace.git_store import GitWorkspaceStore


async def ensure_workspace(session: AsyncSession, *, org_id: str, project_id: str, template_version_id: str | None = None, files: dict[str, str] | None = None) -> StudioWorkspace:
    workspace = (await session.execute(select(StudioWorkspace).where(StudioWorkspace.project_id == project_id))).scalar_one_or_none()
    now = utcnow()
    if workspace is None:
        workspace = StudioWorkspace(project_id=project_id, org_id=org_id, template_version_id=template_version_id, status="provisioning", created_at=now, last_activity_at=now)
        session.add(workspace)
        await session.flush()
    if workspace.org_id != org_id:
        raise PermissionError("Workspace belongs to another organization.")
    if template_version_id and not workspace.template_version_id:
        workspace.template_version_id = template_version_id
    if files is not None:
        await sync_workspace_files(session, workspace, files, message="studio: initial canonical sync", index=True)
    if workspace.status == "provisioning":
        existing = await read_canonical_files(session, workspace.id)
        if files is None and existing:
            await sync_workspace_files(session, workspace, existing, message="studio: workspace ready", index=False)
        workspace.status = "ready"
    workspace.last_activity_at = now
    await session.flush()
    return workspace


async def get_workspace_by_project(session: AsyncSession, *, project_id: str, org_id: str | None = None) -> StudioWorkspace | None:
    workspace = (await session.execute(select(StudioWorkspace).where(StudioWorkspace.project_id == project_id))).scalar_one_or_none()
    if workspace is not None and org_id is not None and workspace.org_id != org_id:
        raise PermissionError("Workspace belongs to another organization.")
    return workspace


async def get_workspace_by_id(session: AsyncSession, workspace_id: str, org_id: str | None = None) -> StudioWorkspace | None:
    workspace = (await session.execute(select(StudioWorkspace).where(StudioWorkspace.id == workspace_id))).scalar_one_or_none()
    if workspace is not None and org_id is not None and workspace.org_id != org_id:
        raise PermissionError("Workspace belongs to another organization.")
    return workspace


async def sync_workspace_files(session: AsyncSession, workspace: StudioWorkspace, files: dict[str, str], *, message: str = "studio: sync", index: bool = True, changed_paths: list[str] | None = None) -> dict[str, Any]:
    changed = await write_canonical_files(session, workspace.id, files)
    git_store = GitWorkspaceStore(workspace.id)
    revision = git_store.commit(files, message)
    workspace.current_revision = revision
    workspace.git_storage_key = f"workspaces/{workspace.id}/repo"
    workspace.status = "ready"
    workspace.last_activity_at = utcnow()
    await session.flush()
    index_result: IndexResult | None = None
    if index:
        targets = changed_paths if changed_paths is not None else changed
        index_result = await reindex_workspace_files(session, workspace.id, files, targets)
    return {"workspace": workspace, "changed_paths": changed, "revision": revision, "index": index_result}


async def commit_workspace_files(session: AsyncSession, workspace: StudioWorkspace, files: dict[str, str], *, message: str = "studio: agent commit", changed_paths: list[str] | None = None) -> dict[str, Any]:
    return await sync_workspace_files(session, workspace, files, message=message, index=True, changed_paths=changed_paths)


async def workspace_info(session: AsyncSession, workspace: StudioWorkspace) -> dict[str, Any]:
    files = await read_canonical_files(session, workspace.id)
    return {
        "workspace_id": workspace.id,
        "project_id": workspace.project_id,
        "org_id": workspace.org_id,
        "template_version_id": workspace.template_version_id,
        "status": workspace.status,
        "current_revision": workspace.current_revision,
        "git_storage_key": workspace.git_storage_key,
        "file_count": len(files),
        "total_bytes": sum(len(content.encode("utf-8")) for content in files.values()),
        "last_activity_at": workspace.last_activity_at.isoformat() if workspace.last_activity_at else None,
        "files": [{"path": path, "size_bytes": len(content.encode("utf-8"))} for path, content in sorted(files.items())],
    }
