from __future__ import annotations

import re
import time
from uuid import uuid4

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from studio_engine.api.deps import get_current_claims, require_project_access
from studio_engine.api.schemas import TerminalRunRequest
from studio_engine.workspace.policy import autonomy
from studio_engine.agent import safe_apply as tx
from studio_engine.api.routes.compose import repairs
from studio_engine.editor_contracts import parse_tool_error
from studio_engine.db.session import get_session_factory
from studio_engine.sandbox.binding_manager import SandboxBindingManager
from studio_engine.sandbox.providers.base import SandboxUnavailableError
from studio_engine.security.command_allowlist import CommandPolicyError, parse_command_string, validate_command_argv
from studio_engine.security.secret_redactor import sanitize_terminal_output
from studio_engine.workspace.manager import ensure_workspace, get_workspace_by_project, read_canonical_files

router = APIRouter()


def register_failure(files, output, workspace, claims):
    now = time.monotonic()
    for issue in parse_tool_error(sanitize_terminal_output(output[-32000:])):
        path = (issue.file or '').replace('\\', '/').removeprefix('/workspace/').removeprefix('./')
        if path not in files or len(files[path]) > 12000:
            continue
        try:
            tx.safe(path)
        except ValueError:
            continue
        if tx.contains_secret(files[path]) or tx.contains_secret(path):
            continue
        match = re.match(r'TS\d+', issue.message)
        error = {'file': path, 'line': issue.line, 'col': issue.col,
                 'code': match[0] if match else issue.code, 'message': 'Command failed at the indicated source location.'}
        error_id = str(uuid4())
        if len(repairs) >= 32:
            repairs.pop(next(iter(repairs)))
        repairs[error_id] = (now + 300, str(claims['org_id']), claims['user_id'], str(workspace.project_id),
                             workspace.current_revision, tx.hashes(files), {path: files[path]}, error)
        return {'error_id': error_id, 'error': error}
    return {}


@router.post("/terminal/{project_id}/run")
async def terminal_run(project_id: str, input: TerminalRunRequest, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    try:
        argv = input.command if isinstance(input.command, list) else parse_command_string(input.command)
        validate_command_argv([str(arg) for arg in argv])
    except CommandPolicyError as exc:
        return JSONResponse({"error": {"code": exc.code, "message": str(exc)}}, status_code=403)
    async with get_session_factory()() as session:
        workspace = await get_workspace_by_project(session, project_id=project_id, org_id=str(claims["org_id"]))
        if workspace is None:
            workspace = await ensure_workspace(session, org_id=str(claims["org_id"]), project_id=project_id, files={})
        if autonomy(workspace.id) <= 2:
            return JSONResponse({'error': {'code': 'REVIEW_REQUIRED', 'message': 'Terminal disabled by workspace policy.'}}, status_code=409)
        files = await read_canonical_files(session, workspace.id)
        manager = SandboxBindingManager(session)
        try:
            async def operation(binding, recovered):
                return await manager.provider.run_command(binding.provider_sandbox_id, [str(arg) for arg in argv], cwd=input.cwd, timeout_seconds=min(60, max(1, input.timeout_ms // 1000)))
            result, binding, recovered = await manager.with_recovery(workspace_id=workspace.id, org_id=workspace.org_id, project_id=project_id, canonical_files=files, operation=operation)
            diagnostic = register_failure(files, f'{result.stdout}\n{result.stderr}', workspace, claims) if result.exit_code else {}
            await session.commit()
            return {**diagnostic, "ok": result.exit_code == 0, "exit_code": result.exit_code, "stdout": sanitize_terminal_output(result.stdout), "stderr": sanitize_terminal_output(result.stderr), "command": [str(arg) for arg in argv], "recovered": recovered, "sandbox_status": binding.status}
        except SandboxUnavailableError as exc:
            await session.rollback()
            return JSONResponse({"error": {"code": exc.code, "message": str(exc)}}, status_code=503)


@router.post("/terminal/{project_id}/cancel")
async def terminal_cancel(project_id: str, claims: dict = Depends(get_current_claims)):
    require_project_access(claims, project_id)
    return {"ok": True, "project_id": project_id, "status": "cancelled"}
