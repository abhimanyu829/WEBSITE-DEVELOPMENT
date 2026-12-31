from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from studio_engine.api.deps import get_current_claims, require_project_access
from studio_engine.db.session import get_session_factory
from studio_engine.security.path_policy import PathPolicyError, validate_project_path
from studio_engine.security.secret_redactor import is_sensitive_path
from studio_engine.workspace.manager import get_workspace_by_project, read_canonical_files

router = APIRouter()


@router.get("/files/{project_id}")
async def list_files(project_id: str, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=project_id, org_id=str(claims["org_id"]))
        if workspace is None:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Workspace not found."}}, status_code=404)
        files = await read_canonical_files(session, workspace.id)
        entries = [
            {"path": path, "size_bytes": len(content.encode("utf-8")), "sha256": __import__("hashlib").sha256(content.encode("utf-8")).hexdigest(), "version": None}
            for path, content in sorted(files.items()) if not is_sensitive_path(path)
        ]
        return {"project_id": project_id, "files": entries, "count": len(entries)}


@router.get("/files/{project_id}/{path:path}")
async def read_file(project_id: str, path: str, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    try:
        normalized = validate_project_path(path)
    except PathPolicyError as exc:
        return JSONResponse({"error": {"code": exc.code, "message": str(exc)}}, status_code=403)
    if is_sensitive_path(normalized):
        return JSONResponse({"error": {"code": "SECRET_PATH_BLOCKED", "message": "Secret files are never exposed."}}, status_code=403)
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=project_id, org_id=str(claims["org_id"]))
        if workspace is None:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Workspace not found."}}, status_code=404)
        files = await read_canonical_files(session, workspace.id)
        if normalized not in files:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "File not found."}}, status_code=404)
        content = files[normalized]
        lines = content.splitlines()
        return {"project_id": project_id, "path": normalized, "content": content, "total_lines": len(lines), "size_bytes": len(content.encode("utf-8"))}
