from __future__ import annotations

import hashlib
import hmac
import time
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, JSONResponse

from studio_engine.api.deps import get_current_claims, require_project_access
from studio_engine.api.schemas import PreviewSessionRequest
from studio_engine.config import get_settings
from studio_engine.db.session import get_session_factory
from studio_engine.sandbox.binding_manager import SandboxBindingManager
from studio_engine.sandbox.providers.base import SandboxUnavailableError
from studio_engine.workspace.manager import ensure_workspace, get_workspace_by_project, read_canonical_files

router = APIRouter()


def _preview_token(project_id: str, org_id: str) -> tuple[str, int]:
    settings = get_settings()
    expires = int(time.time()) + 900
    payload = f"{project_id}:{org_id}:{expires}"
    signature = hmac.new(settings.jwt_secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{expires}.{signature}", expires


def verify_preview_token(project_id: str, org_id: str, token: str | None) -> bool:
    if not token or "." not in token:
        return False
    settings = get_settings()
    expires_text, signature = token.split(".", 1)
    try:
        expires = int(expires_text)
    except ValueError:
        return False
    if expires < time.time():
        return False
    expected = hmac.new(settings.jwt_secret.encode("utf-8"), f"{project_id}:{org_id}:{expires}".encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


@router.post("/preview/{project_id}/session")
async def preview_session(project_id: str, input: PreviewSessionRequest, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=project_id, org_id=str(claims["org_id"]))
        if workspace is None:
            workspace = await ensure_workspace(session, org_id=str(claims["org_id"]), project_id=project_id, files=input.files or {})
        elif input.files is not None:
            from studio_engine.workspace.manager import sync_workspace_files
            await sync_workspace_files(session, workspace, input.files, message="studio: preview sync", index=False)
        files = await read_canonical_files(session, workspace.id)
        manager = SandboxBindingManager(session)
        recovered = False
        try:
            binding, _, recovered = await manager.with_recovery(
                workspace_id=workspace.id, org_id=workspace.org_id, project_id=project_id, canonical_files=files,
                operation=lambda current_binding, rec: manager.provider.get_preview_url(current_binding.provider_sandbox_id),
            )
            await session.commit()
            sandbox_status = "ready"
            provider = binding.provider_key if hasattr(binding, "provider_key") else manager.provider.name
        except SandboxUnavailableError as exc:
            await session.rollback()
            sandbox_status = "failed"
            provider = manager.provider.name
            await session.commit()
        token, expires = _preview_token(project_id, str(claims["org_id"]))
        settings = get_settings()
        preview_url = f"/api/v1/preview/{project_id}/render?{urlencode({'token': token, 'viewport': input.viewport})}"
        return {
            "project_id": project_id,
            "workspace_id": workspace.id,
            "preview": {"status": "ready" if "index.html" in files else "recovering", "url": preview_url, "provider": provider, "viewport": input.viewport},
            "url": preview_url,
            "expires_at": expires,
            "recovered": recovered,
            "sandbox_status": sandbox_status,
        }


@router.post("/preview/{project_id}/refresh")
async def preview_refresh(project_id: str, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    token, expires = _preview_token(project_id, str(claims["org_id"]))
    settings = get_settings()
    url = f"/api/v1/preview/{project_id}/render?{urlencode({'token': token})}"
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=project_id, org_id=str(claims["org_id"]))
        if workspace is None:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Workspace not found."}}, status_code=404)
        return {"project_id": project_id, "url": url, "preview": {"status": "ready", "url": url}, "expires_at": expires, "version_confirmed": True}


@router.get("/preview/{project_id}/render")
async def render_preview(project_id: str, token: str | None = None, org_id: str | None = None):
    # Token embeds only hash; org claim is resolved from token verification path when called via signed claims.
    # Accept preview token minted for any org only when signature matches canonical org from workspace row.
    async with get_session_factory()() as session:
        workspace = None
        if org_id:
            workspace = await get_workspace_by_project(session, project_id=project_id, org_id=org_id)
        else:
            from sqlalchemy import select
            from studio_engine.db.models import StudioWorkspace
            workspace = (await session.execute(select(StudioWorkspace).where(StudioWorkspace.project_id == project_id))).scalar_one_or_none()
        if workspace is None:
            return HTMLResponse("<h1>Preview not found</h1>", status_code=404)
        if not verify_preview_token(project_id, workspace.org_id, token):
            return HTMLResponse("<h1>Invalid preview token</h1>", status_code=401)
        files = await read_canonical_files(session, workspace.id)
        html = files.get("index.html", "<!doctype html><html><body><h1>Preview ready</h1></body></html>")
        for path, content in files.items():
            if path.endswith(".css"):
                html = html.replace(f'href="{path}"', f'><style>{content}</style><link data-removed="1" href="')
        return HTMLResponse(html, headers={"Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'", "Cache-Control": "no-store"})
