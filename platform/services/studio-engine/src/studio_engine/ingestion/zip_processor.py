from __future__ import annotations

import hashlib
import io
import re
import zipfile
from dataclasses import dataclass, field
from pathlib import PurePosixPath

from studio_engine.config import get_settings
from studio_engine.security.path_policy import PathPolicyError, validate_project_path
from studio_engine.security.secret_redactor import is_sensitive_path

BLOCKED_EXTENSIONS = frozenset({
    ".exe", ".dll", ".so", ".dylib", ".dmg", ".msi", ".bat", ".cmd", ".ps1", ".sh", ".com", ".scr", ".jar", ".class",
    ".zip", ".tar", ".gz", ".rar", ".7z", ".iso", ".img", ".bin",
})
BINARY_EXTENSIONS = frozenset({
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svgz", ".woff", ".woff2", ".ttf", ".otf", ".eot",
    ".mp3", ".mp4", ".webm", ".mov", ".avi", ".pdf", ".wasm",
})


class ZipSecurityError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass
class ExtractedFile:
    path: str
    content: str | None
    raw: bytes
    language: str | None = None
    size_bytes: int = 0
    sha256: str = ""
    is_binary: bool = False


@dataclass
class ProcessedArchive:
    files: list[ExtractedFile] = field(default_factory=list)
    compressed_bytes: int = 0
    uncompressed_bytes: int = 0
    zip_sha256: str = ""
    rejected: list[dict[str, str]] = field(default_factory=list)


def _looks_binary(path: str, data: bytes) -> bool:
    suffix = PurePosixPath(path).suffix.lower()
    if suffix in BINARY_EXTENSIONS:
        return True
    if b"\x00" in data[:4096]:
        return True
    try:
        data.decode("utf-8")
        return False
    except UnicodeDecodeError:
        return True


def _is_symlink(info: zipfile.ZipInfo) -> bool:
    mode = (info.external_attr >> 16) & 0o170000
    return mode == 0o120000


def process_zip_bytes(data: bytes, *, max_compressed_bytes: int | None = None, max_uncompressed_bytes: int | None = None) -> ProcessedArchive:
    settings = get_settings()
    max_compressed = max_compressed_bytes or settings.max_upload_compressed_bytes
    max_uncompressed = max_uncompressed_bytes or settings.max_upload_uncompressed_bytes
    if not data:
        raise ZipSecurityError("EMPTY_ARCHIVE", "ZIP archive is empty.")
    if len(data) > max_compressed:
        raise ZipSecurityError("ARCHIVE_TOO_LARGE", "ZIP archive exceeds the compressed size limit.")
    if not zipfile.is_zipfile(io.BytesIO(data)):
        raise ZipSecurityError("INVALID_ZIP", "Uploaded file is not a valid ZIP archive.")

    archive = ProcessedArchive(compressed_bytes=len(data), zip_sha256=hashlib.sha256(data).hexdigest())
    total_uncompressed = 0
    entry_count = 0
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        infos = zf.infolist()
        entry_count = len(infos)
        if entry_count > settings.max_zip_entries:
            raise ZipSecurityError("TOO_MANY_ENTRIES", "ZIP archive has too many entries.")
        for info in infos:
            if info.is_dir():
                continue
            raw_name = info.filename
            if "\\" in raw_name or "\x00" in raw_name or raw_name.startswith("/") or re.match(r"^[A-Za-z]:", raw_name):
                raise ZipSecurityError("PATH_TRAVERSAL", f"Unsafe archive entry path: {raw_name}")
            if _is_symlink(info):
                raise ZipSecurityError("SYMLINK_BLOCKED", f"Symlink entry is blocked: {raw_name}")
            parts = [part for part in raw_name.split("/") if part not in ("", ".")]
            if ".." in parts or len(parts) > settings.max_zip_depth:
                raise ZipSecurityError("PATH_TRAVERSAL", f"Unsafe archive entry path: {raw_name}")
            try:
                path = validate_project_path(PurePosixPath(*parts).as_posix(), allow_reserved=True, allow_sensitive=True)
            except PathPolicyError as exc:
                raise ZipSecurityError(exc.code, str(exc)) from exc
            suffix = PurePosixPath(path).suffix.lower()
            if suffix in BLOCKED_EXTENSIONS:
                raise ZipSecurityError("FILE_TYPE_BLOCKED", f"Executable or nested archive entry is blocked: {path}")
            if info.file_size < 0:
                raise ZipSecurityError("INVALID_ZIP", f"Invalid entry size: {path}")
            total_uncompressed += info.file_size
            if total_uncompressed > max_uncompressed:
                raise ZipSecurityError("ZIP_BOMB", "ZIP archive expands beyond the uncompressed size limit.")
            ratio = (total_uncompressed / len(data)) if len(data) else 0
            if ratio > settings.max_zip_ratio and total_uncompressed > 1024 * 1024:
                raise ZipSecurityError("ZIP_BOMB", "ZIP archive compression ratio exceeds the safety limit.")
            with zf.open(info, "r") as handle:
                raw = handle.read(max_uncompressed + 1)
            if len(raw) > max_uncompressed:
                raise ZipSecurityError("ZIP_BOMB", "ZIP entry expands beyond the uncompressed size limit.")
            sensitive = is_sensitive_path(path)
            binary = sensitive or _looks_binary(path, raw)
            text = None if binary else raw.decode("utf-8", errors="replace")
            archive.files.append(ExtractedFile(
                path=path,
                content=text,
                raw=raw,
                size_bytes=len(raw),
                sha256=hashlib.sha256(raw).hexdigest(),
                is_binary=binary,
            ))
    archive.uncompressed_bytes = total_uncompressed
    archive.files.sort(key=lambda item: item.path)
    return archive


def process_zip_path(path: str) -> ProcessedArchive:
    with open(path, "rb") as handle:
        return process_zip_bytes(handle.read())
