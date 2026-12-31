from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import sys
import time
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from bs4 import BeautifulSoup

from studio_engine.config import get_settings
from studio_engine.security.path_policy import PathPolicyError, resolve_workspace_path, validate_project_path


class ProviderNotFound404(RuntimeError):
    pass


class ProviderTimeout(RuntimeError):
    pass


class SandboxUnreachable(RuntimeError):
    pass


class SandboxUnavailableError(RuntimeError):
    def __init__(self, reason: str = "sandbox_unavailable"):
        self.reason = reason
        self.code = "SANDBOX_UNAVAILABLE"
        message = "Workspace temporarily unavailable — retry." if reason == "provider_down" else "Workspace was restarted. Your edit was not applied. Retry."
        super().__init__(message)


@dataclass
class SandboxBuildResult:
    ok: bool
    log: str
    issues: list[str] = field(default_factory=list)
    duration_ms: int = 0


@dataclass
class SandboxExecResult:
    exit_code: int
    stdout: str
    stderr: str


class SandboxProvider(ABC):
    name: str = "base"

    @abstractmethod
    async def create(self, *, org_id: str, project_id: str, ttl_seconds: int = 1800) -> dict[str, Any]: ...

    @abstractmethod
    async def sync_files(self, sandbox_id: str, files: dict[str, str], *, org_id: str | None = None, project_id: str | None = None) -> None: ...

    @abstractmethod
    async def read_file(self, sandbox_id: str, path: str) -> str: ...

    @abstractmethod
    async def list_files(self, sandbox_id: str) -> dict[str, str]: ...

    @abstractmethod
    async def delete_file(self, sandbox_id: str, path: str) -> None: ...

    @abstractmethod
    async def build(self, sandbox_id: str, files: dict[str, str] | None = None, *, org_id: str | None = None, project_id: str | None = None) -> SandboxBuildResult: ...

    @abstractmethod
    async def run_command(self, sandbox_id: str, argv: list[str], *, cwd: str = "/workspace", timeout_seconds: int = 60) -> SandboxExecResult: ...

    @abstractmethod
    async def get_preview_url(self, sandbox_id: str) -> str: ...

    @abstractmethod
    async def health(self) -> dict[str, Any]: ...

    @abstractmethod
    async def destroy(self, sandbox_id: str) -> None: ...


def validate_static_project(files: dict[str, str]) -> SandboxBuildResult:
    started = time.perf_counter()
    issues: list[str] = []
    log: list[str] = []
    if not files:
        issues.append("Project has no files.")
    html_files = [path for path in files if path.endswith((".html", ".htm"))]
    index = files.get("index.html") or (files.get(html_files[0]) if html_files else None)
    package_raw = files.get("package.json")
    if index is None and not package_raw:
        issues.append("Missing index.html entry page.")
    if index is not None:
        lower = index.lower()
        if "<html" not in lower or "</html>" not in lower:
            issues.append("index.html is not a valid HTML document.")
        if "<script" in lower:
            scripts = re.findall(r"<script\b[^>]*>([\s\S]*?)</script>", index, flags=re.IGNORECASE)
            log.append(f"[build] index.html {len(index.encode('utf-8'))} bytes, {len(scripts)} inline script block(s)")
        else:
            log.append(f"[build] index.html {len(index.encode('utf-8'))} bytes")
    if package_raw:
        try:
            package = json.loads(package_raw)
            log.append(f"[build] package.json name={package.get('name', 'unnamed')}")
        except json.JSONDecodeError as exc:
            issues.append(f"package.json is invalid JSON: {exc.msg}")
    for path, content in files.items():
        try:
            validate_project_path(path)
        except PathPolicyError as exc:
            issues.append(f"{path}: {exc}")
        if path.endswith(".json"):
            try:
                json.loads(content)
            except json.JSONDecodeError as exc:
                issues.append(f"{path}: invalid JSON ({exc.msg})")
    duration = int((time.perf_counter() - started) * 1000)
    ok = len(issues) == 0
    log.append(f"[build] {'passed' if ok else 'failed'} in {duration} ms")
    return SandboxBuildResult(ok=ok, log="\n".join(log), issues=issues, duration_ms=duration)


class LocalWorkspaceSandboxProvider(SandboxProvider):
    """Isolated local filesystem sandbox used for tests and no-credential local mode."""

    name = "local"

    def __init__(self, storage_dir: Path | None = None, *, allow_process_commands: bool = False):
        settings = get_settings()
        self.root = (storage_dir or settings.storage_path / "sandboxes").resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.allow_process_commands = allow_process_commands or settings.environment in ("development", "test", "local")
        self._handles: dict[str, dict[str, Any]] = {}
        self._lock = asyncio.Lock()

    def _workspace_dir(self, sandbox_id: str) -> Path:
        if not re.match(r"^[A-Za-z0-9_-]{4,80}$", sandbox_id):
            raise ProviderNotFound404("Sandbox not found.")
        return self.root / sandbox_id / "workspace"

    def _get_handle(self, sandbox_id: str, org_id: str | None = None, project_id: str | None = None) -> dict[str, Any]:
        handle = self._handles.get(sandbox_id)
        if handle is None:
            raise ProviderNotFound404("Sandbox not found.")
        if handle.get("destroyed"):
            raise ProviderNotFound404("Sandbox not found.")
        if handle["expires_at"] <= datetime.now(timezone.utc):
            raise ProviderNotFound404("Sandbox expired.")
        if org_id and handle["org_id"] != org_id:
            raise PermissionError("Sandbox belongs to another organization.")
        if project_id and handle["project_id"] != project_id:
            raise PermissionError("Sandbox belongs to another project.")
        return handle

    async def create(self, *, org_id: str, project_id: str, ttl_seconds: int = 1800) -> dict[str, Any]:
        async with self._lock:
            sandbox_id = f"sbx_{uuid.uuid4().hex[:20]}"
            workspace = self._workspace_dir(sandbox_id)
            workspace.mkdir(parents=True, exist_ok=True)
            expires = datetime.now(timezone.utc) + timedelta(seconds=max(30, ttl_seconds))
            handle = {"id": sandbox_id, "org_id": org_id, "project_id": project_id, "workspace": workspace, "expires_at": expires, "created_at": datetime.now(timezone.utc), "destroyed": False, "last_used": time.time()}
            self._handles[sandbox_id] = handle
            return {"id": sandbox_id, "provider": self.name, "expiresAt": expires.isoformat(), "workspace_dir": "/workspace"}

    async def sync_files(self, sandbox_id: str, files: dict[str, str], *, org_id: str | None = None, project_id: str | None = None) -> None:
        handle = self._get_handle(sandbox_id, org_id, project_id)
        workspace = handle["workspace"]
        preserve_dirs = {"node_modules", ".next", ".data", ".git", ".venv"}
        for existing in list(workspace.rglob("*")):
            rel_parts = existing.relative_to(workspace).parts
            if any(part in preserve_dirs for part in rel_parts):
                continue
            if existing.is_file() and not existing.name.endswith((".db", ".db-wal", ".db-shm")):
                rel_posix = existing.relative_to(workspace).as_posix()
                if rel_posix not in files:
                    existing.unlink()
        for path, content in files.items():
            target = resolve_workspace_path(workspace, path)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
        handle["last_used"] = time.time()

    async def read_file(self, sandbox_id: str, path: str) -> str:
        handle = self._get_handle(sandbox_id)
        target = resolve_workspace_path(handle["workspace"], path)
        if not target.exists():
            raise FileNotFoundError(path)
        return target.read_text(encoding="utf-8")

    async def list_files(self, sandbox_id: str) -> dict[str, str]:
        handle = self._get_handle(sandbox_id)
        skip_dirs = {"node_modules", ".next", ".git", ".venv", "__pycache__"}
        result: dict[str, str] = {}
        for file_path in sorted(handle["workspace"].rglob("*")):
            rel_parts = file_path.relative_to(handle["workspace"]).parts
            if any(part in skip_dirs for part in rel_parts):
                continue
            if file_path.is_file():
                rel = file_path.relative_to(handle["workspace"]).as_posix()
                try:
                    result[rel] = file_path.read_text(encoding="utf-8")
                except UnicodeDecodeError:
                    continue
        return result

    async def delete_file(self, sandbox_id: str, path: str) -> None:
        handle = self._get_handle(sandbox_id)
        target = resolve_workspace_path(handle["workspace"], path)
        if target.exists():
            target.unlink()

    async def build(self, sandbox_id: str, files: dict[str, str] | None = None, *, org_id: str | None = None, project_id: str | None = None) -> SandboxBuildResult:
        handle = self._get_handle(sandbox_id, org_id, project_id)
        if files is not None:
            await self.sync_files(sandbox_id, files, org_id=org_id, project_id=project_id)
        current = await self.list_files(sandbox_id)
        static_res = validate_static_project(current)
        if not static_res.ok:
            return static_res
        workspace: Path = handle["workspace"]
        # Run real Next.js / TypeScript build when node_modules is already installed locally.
        if (workspace / "package.json").exists() and (workspace / "node_modules").exists() and self.allow_process_commands:
            try:
                pkg = json.loads((workspace / "package.json").read_text(encoding="utf-8"))
                scripts = pkg.get("scripts") or {}
                if "build" in scripts:
                    started = time.perf_counter()
                    exec_res = await self.run_command(sandbox_id, ["npm", "run", "build"], timeout_seconds=90)
                    duration = int((time.perf_counter() - started) * 1000)
                    combined = "\n".join(filter(None, [static_res.log, exec_res.stdout, exec_res.stderr]))
                    issues = [] if exec_res.exit_code == 0 else [line for line in (exec_res.stderr + "\n" + exec_res.stdout).splitlines() if line.strip()][:10]
                    return SandboxBuildResult(ok=exec_res.exit_code == 0, log=combined[:12000], issues=issues, duration_ms=duration)
            except Exception:
                pass
        return static_res

    async def run_command(self, sandbox_id: str, argv: list[str], *, cwd: str = "/workspace", timeout_seconds: int = 60) -> SandboxExecResult:
        if not self.allow_process_commands:
            return SandboxExecResult(exit_code=126, stdout="", stderr="Process execution is disabled in this runtime.")
        handle = self._get_handle(sandbox_id)
        workspace = handle["workspace"]
        resolved_exe = shutil.which(argv[0]) or argv[0]
        resolved_argv = [resolved_exe, *argv[1:]]
        env = {
            "PATH": os.environ.get("PATH", ""),
            "HOME": str(workspace),
            "NODE_ENV": "development",
            "CI": "1",
        }
        # Preserve minimal OS vars needed by Node.js / npm / Python on Windows.
        for key in ("SYSTEMROOT", "WINDIR", "COMSPEC", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "TEMP", "TMP"):
            if key in os.environ:
                env[key] = os.environ[key]
        process = None
        try:
            process = await asyncio.create_subprocess_exec(*resolved_argv, cwd=str(workspace), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=env)
            stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=min(timeout_seconds, 120))
            return SandboxExecResult(exit_code=process.returncode or 0, stdout=stdout.decode("utf-8", errors="replace")[:20000], stderr=stderr.decode("utf-8", errors="replace")[:20000])
        except asyncio.TimeoutError:
            if process is not None:
                process.kill()
            return SandboxExecResult(exit_code=124, stdout="", stderr="Command timed out.")
        except Exception as exc:
            return SandboxExecResult(exit_code=127, stdout="", stderr=f"Execution failed: {type(exc).__name__}: {exc}")

    async def get_preview_url(self, sandbox_id: str) -> str:
        self._get_handle(sandbox_id)
        return f"/api/studio/preview/{sandbox_id}/frame"

    async def health(self) -> dict[str, Any]:
        return {"ok": True, "provider": self.name, "handles": len([h for h in self._handles.values() if not h.get("destroyed")])}

    async def destroy(self, sandbox_id: str) -> None:
        handle = self._handles.pop(sandbox_id, None)
        if handle:
            handle["destroyed"] = True
            shutil.rmtree(handle["workspace"].parent, ignore_errors=True)

    def inspect(self, sandbox_id: str) -> dict[str, Any] | None:
        return self._handles.get(sandbox_id)

    def kill_for_test(self, sandbox_id: str) -> None:
        handle = self._handles.pop(sandbox_id, None)
        if handle:
            handle["destroyed"] = True
            shutil.rmtree(handle["workspace"].parent, ignore_errors=True)


_LOCAL_PROVIDER: LocalWorkspaceSandboxProvider | None = None


def get_local_sandbox_provider() -> LocalWorkspaceSandboxProvider:
    global _LOCAL_PROVIDER
    if _LOCAL_PROVIDER is None:
        _LOCAL_PROVIDER = LocalWorkspaceSandboxProvider()
    return _LOCAL_PROVIDER


def reset_local_sandbox_provider() -> None:
    global _LOCAL_PROVIDER
    _LOCAL_PROVIDER = None
