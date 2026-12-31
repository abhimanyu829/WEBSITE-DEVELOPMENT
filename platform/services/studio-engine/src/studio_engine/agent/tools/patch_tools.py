from __future__ import annotations

import difflib

from studio_engine.agent.tools.file_tools import tool_read_file
from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.security.path_policy import PathPolicyError, assert_safe_write, validate_project_path

MAX_WRITE_FILE_BYTES = 16 * 1024


def _error(code: str, message: str, **extra) -> dict:
    return {"ok": False, "error_code": code, "error": message, **extra}


def tool_write_patch(runtime: ToolRuntime, path: str, search: str, replace: str, occurrence: int | None = None) -> dict:
    if search == "":
        return _error("VALIDATION_ERROR", "search must not be empty.")
    try:
        safe = assert_safe_write(path)
    except PathPolicyError as exc:
        return _error(exc.code, str(exc))
    read = tool_read_file(runtime, safe)
    if not read.get("ok"):
        return _error("READ_BEFORE_WRITE_REQUIRED", "Read the file before patching it.", path=safe)
    content = runtime.files[safe]
    matches = [index for index in range(len(content)) if content.startswith(search, index)]
    if len(matches) == 0:
        return _error("PATCH_FAILED", f"Search text not found in {safe}.", path=safe)
    if len(matches) > 1 and occurrence is None:
        return _error("PATCH_FAILED", f"Search text matched {len(matches)} times in {safe}; specify occurrence or a unique search.", path=safe, matches=len(matches))
    count = 1 if occurrence is None else int(occurrence)
    if count < 1 or count > len(matches):
        return _error("PATCH_FAILED", f"Occurrence {count} is out of range (1-{len(matches)}).", path=safe)
    position = matches[count - 1]
    updated = content[:position] + replace + content[position + len(search):]
    runtime.files[safe] = updated
    runtime.mark_changed(safe)
    diff = "\n".join(difflib.unified_diff(content.splitlines(), updated.splitlines(), fromfile=f"a/{safe}", tofile=f"b/{safe}", lineterm=""))[:6000]
    return {"ok": True, "applied": True, "path": safe, "occurrence": count, "matches": len(matches), "diff": diff, "sha256": _sha(updated)}


def tool_write_file(runtime: ToolRuntime, path: str, content: str) -> dict:
    try:
        safe = assert_safe_write(path)
    except PathPolicyError as exc:
        return _error(exc.code, str(exc))
    existing = runtime.files.get(safe)
    if existing is not None and len(existing.encode("utf-8")) > MAX_WRITE_FILE_BYTES:
        return _error("WRITE_FILE_TOO_LARGE", f"write_file is only allowed for new files or files under {MAX_WRITE_FILE_BYTES} bytes; use write_patch.")
    runtime.files[safe] = content
    runtime.mark_changed(safe)
    return {"ok": True, "written": True, "path": safe, "size_bytes": len(content.encode("utf-8")), "created": existing is None, "sha256": _sha(content)}


def tool_create_file(runtime: ToolRuntime, path: str, content: str) -> dict:
    try:
        safe = assert_safe_write(path)
    except PathPolicyError as exc:
        return _error(exc.code, str(exc))
    if safe in runtime.files:
        return _error("CONFLICT", f"File already exists: {safe}")
    runtime.files[safe] = content
    runtime.mark_changed(safe)
    return {"ok": True, "created": True, "path": safe, "size_bytes": len(content.encode("utf-8"))}


def tool_delete_file(runtime: ToolRuntime, path: str, confirmed: bool = False) -> dict:
    try:
        safe = validate_project_path(path)
    except PathPolicyError as exc:
        return _error(exc.code, str(exc))
    if safe not in runtime.files:
        return _error("NOT_FOUND", f"File not found: {safe}")
    if not (confirmed or runtime.confirmed or runtime.deletion_allowed):
        return _error("APPROVAL_REQUIRED", "Deleting a file requires user confirmation or an explicit deletion in the approved plan.")
    del runtime.files[safe]
    runtime.mark_changed(safe)
    return {"ok": True, "deleted": True, "path": safe}


def _sha(text: str) -> str:
    import hashlib
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
