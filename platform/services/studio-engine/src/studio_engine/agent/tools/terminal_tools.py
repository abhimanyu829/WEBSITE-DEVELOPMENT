from __future__ import annotations

import asyncio

from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.security.command_allowlist import CommandPolicyError, parse_command_string, validate_command_argv
from studio_engine.security.secret_redactor import sanitize_terminal_output


def _error(code: str, message: str) -> dict:
    return {"ok": False, "error_code": code, "error": message}


async def tool_run_terminal(runtime: ToolRuntime, command: str | list[str], timeout_ms: int = 60000) -> dict:
    try:
        argv = command if isinstance(command, list) else parse_command_string(str(command))
        validate_command_argv([str(arg) for arg in argv], mode=runtime.mode)
    except CommandPolicyError as exc:
        return _error(exc.code, str(exc))
    # If no live sandbox is attached, run a safe metadata-only local response for read-only inspection commands.
    if runtime.sandbox_manager is None or runtime.binding is None:
        joined = " ".join(argv)
        if argv[0] in ("ls", "cat", "head", "tail", "grep", "find", "git"):
            return {"ok": True, "exit_code": 0, "stdout": "", "stderr": "", "dry_run": True, "command": joined[:200]}
        return _error("SANDBOX_UNAVAILABLE", "Workspace temporarily unavailable — retry.")
    try:
        # Ensure latest in-memory edits are synced into the isolated local workspace before executing commands.
        await runtime.sandbox_manager.provider.sync_files(runtime.binding.provider_sandbox_id, runtime.files, org_id=runtime.org_id, project_id=runtime.project_id)
        result = await runtime.sandbox_manager.provider.run_command(runtime.binding.provider_sandbox_id, argv, cwd="/workspace", timeout_seconds=min(120, max(1, timeout_ms // 1000)))
        return {"ok": True, "exit_code": result.exit_code, "stdout": sanitize_terminal_output(result.stdout), "stderr": sanitize_terminal_output(result.stderr), "command": " ".join(argv)}
    except Exception as exc:
        if "NotFound" in type(exc).__name__:
            raise
        return _error("SANDBOX_UNAVAILABLE", "Workspace temporarily unavailable — retry.")
