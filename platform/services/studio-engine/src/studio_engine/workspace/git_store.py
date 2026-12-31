from __future__ import annotations

import hashlib
import shutil
import subprocess
from pathlib import Path

from studio_engine.config import get_settings
from studio_engine.security.path_policy import resolve_workspace_path


class GitWorkspaceStore:
    """Per-workspace git repository in local storage with deterministic hash fallback.

    Uses the standard ``git`` CLI with hard timeouts instead of long-lived
    GitPython process handles, which avoids Python 3.15 Windows shutdown leaks
    while preserving real Git history/revisions whenever git is installed.
    """

    def __init__(self, workspace_id: str):
        settings = get_settings()
        self.workspace_id = workspace_id
        self.repo_dir = settings.storage_path / "workspaces" / workspace_id / "repo"
        self.repo_dir.mkdir(parents=True, exist_ok=True)
        self._git = shutil.which("git")
        if self._git and not (self.repo_dir / ".git").exists():
            self._run(["init", "-q"])
            self._run(["config", "user.name", "Studio Engine"])
            self._run(["config", "user.email", "studio-engine@abhibhideveloper.local"])

    def _run(self, args: list[str], *, timeout: int = 20) -> subprocess.CompletedProcess[bytes] | None:
        if not self._git:
            return None
        try:
            return subprocess.run(
                [self._git, *args],
                cwd=str(self.repo_dir),
                capture_output=True,
                timeout=timeout,
                check=False,
            )
        except Exception:
            return None

    def write_files(self, files: dict[str, str]) -> None:
        for existing in list(self.repo_dir.rglob("*")):
            if existing.is_file() and ".git" not in existing.parts:
                existing.unlink()
        for path, content in files.items():
            target = resolve_workspace_path(self.repo_dir, path)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

    def commit(self, files: dict[str, str], message: str = "studio: sync workspace") -> str:
        self.write_files(files)
        if self._git and (self.repo_dir / ".git").exists():
            try:
                self._run(["add", "-A"])
                status = self._run(["status", "--porcelain"])
                head = self._run(["rev-parse", "--verify", "HEAD"])
                needs_commit = bool(status and status.stdout.strip()) or head is None or head.returncode != 0
                if needs_commit:
                    self._run(["-c", "user.name=Studio Engine", "-c", "user.email=studio-engine@abhibhideveloper.local", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message[:200]])
                resolved = self._run(["rev-parse", "HEAD"])
                if resolved is not None and resolved.returncode == 0 and resolved.stdout.strip():
                    return resolved.stdout.decode("utf-8", errors="replace").strip()
            except Exception:
                pass
        digest = hashlib.sha1()
        for path, content in sorted(files.items()):
            digest.update(path.encode())
            digest.update(content.encode())
        return digest.hexdigest()

    def log(self, limit: int = 20) -> list[dict]:
        if not self._git or not (self.repo_dir / ".git").exists():
            return []
        try:
            result = self._run(["log", f"-n{max(1, limit)}", "--pretty=format:%H%x09%s%x09%aI"])
            if result is None or result.returncode != 0:
                return []
            entries: list[dict] = []
            for line in result.stdout.decode("utf-8", errors="replace").splitlines():
                parts = line.split("\t", 2)
                if len(parts) == 3:
                    entries.append({"sha": parts[0], "message": parts[1], "authored_at": parts[2]})
            return entries
        except Exception:
            return []

    def is_clean(self) -> bool:
        if not self._git or not (self.repo_dir / ".git").exists():
            return True
        try:
            result = self._run(["status", "--porcelain"])
            return result is None or not result.stdout.strip()
        except Exception:
            return True
