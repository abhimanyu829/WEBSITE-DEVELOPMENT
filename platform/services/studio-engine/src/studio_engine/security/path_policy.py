from __future__ import annotations

import re
from pathlib import Path, PurePosixPath

from studio_engine.security.secret_redactor import is_sensitive_path

MAX_PATH_LENGTH = 400
RESERVED_NAMES = {"con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "lpt1", "lpt2", "lpt3"}


class PathPolicyError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def validate_project_path(path: str, *, allow_reserved: bool = False, allow_sensitive: bool = False) -> str:
    if not isinstance(path, str) or not path.strip():
        raise PathPolicyError("INVALID_PATH", "Path is required.")
    raw = path.strip()
    if len(raw) > MAX_PATH_LENGTH:
        raise PathPolicyError("INVALID_PATH", "Path is too long.")
    if "\x00" in raw or any(ord(ch) < 32 for ch in raw):
        raise PathPolicyError("INVALID_PATH", "Path contains control characters.")
    if "\\" in raw:
        raw = raw.replace("\\", "/")
    if raw.startswith("/") or re.match(r"^[A-Za-z]:", raw) or raw.startswith("~"):
        raise PathPolicyError("PATH_ESCAPE", "Absolute paths are not allowed.")
    if ".." in raw.split("/"):
        raise PathPolicyError("PATH_ESCAPE", "Path traversal is not allowed.")
    parts = [part for part in raw.split("/") if part not in ("", ".")]
    if not parts or len(parts) > 20:
        raise PathPolicyError("INVALID_PATH", "Path depth is invalid.")
    for part in parts:
        if len(part) > 160:
            raise PathPolicyError("INVALID_PATH", "Path segment is too long.")
        if not allow_reserved and part.split(".")[0].lower() in RESERVED_NAMES:
            raise PathPolicyError("INVALID_PATH", "Reserved path name is not allowed.")
        if part in (".", ".."):
            raise PathPolicyError("PATH_ESCAPE", "Path traversal is not allowed.")
    normalized = PurePosixPath(*parts).as_posix()
    if not allow_sensitive and is_sensitive_path(normalized):
        raise PathPolicyError("SECRET_PATH_BLOCKED", "Secret or environment files are blocked.")
    return normalized


def resolve_workspace_path(root: str | Path, relative_path: str, *, allow_sensitive_read: bool = False) -> Path:
    root_path = Path(root).resolve()
    if allow_sensitive_read:
        normalized = _validate_raw_path(relative_path)
    else:
        normalized = validate_project_path(relative_path)
    raw_candidate = root_path / normalized
    if raw_candidate.is_symlink():
        raise PathPolicyError("SYMLINK_BLOCKED", "Symlinks are not allowed.")
    for parent in raw_candidate.parents:
        if parent != root_path and parent.is_symlink():
            raise PathPolicyError("SYMLINK_BLOCKED", "Symlink path components are not allowed.")
        if parent == root_path:
            break
    candidate = raw_candidate.resolve()
    try:
        candidate.relative_to(root_path)
    except ValueError as exc:
        raise PathPolicyError("PATH_ESCAPE", "Path escapes the workspace root.") from exc
    if candidate.is_symlink():
        raise PathPolicyError("SYMLINK_BLOCKED", "Symlinks are not allowed.")
    return candidate


def _validate_raw_path(path: str) -> str:
    raw = path.strip().replace("\\", "/")
    if not raw or raw.startswith("/") or ".." in raw.split("/") or "\x00" in raw:
        raise PathPolicyError("PATH_ESCAPE", "Path traversal is not allowed.")
    parts = [part for part in raw.split("/") if part not in ("", ".")]
    if not parts:
        raise PathPolicyError("INVALID_PATH", "Path is required.")
    return PurePosixPath(*parts).as_posix()


def assert_safe_write(path: str) -> str:
    normalized = validate_project_path(path)
    lowered = normalized.lower()
    if lowered.startswith(".env") or lowered.endswith(".pem") or lowered.endswith(".key") or lowered.startswith("secrets."):
        raise PathPolicyError("SECRET_PATH_BLOCKED", "Writing to secret files is blocked.")
    return normalized
