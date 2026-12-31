from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from studio_engine.security.secret_redactor import is_sensitive_path


@dataclass
class ToolRuntime:
    workspace_id: str
    org_id: str
    project_id: str
    mode: str
    files: dict[str, str]
    original_files: dict[str, str] = field(default_factory=dict)
    changed_paths: list[str] = field(default_factory=list)
    deletion_allowed: bool = False
    sandbox_manager: Any = None
    binding: Any = None
    sandbox_id: str | None = None
    build_log: str = ""
    build_issues: list[str] = field(default_factory=list)
    preview_path: str = "/"
    console_errors: list[dict[str, Any]] = field(default_factory=list)
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    screenshots: list[str] = field(default_factory=list)
    confirmed: bool = False
    metadata: dict[str, Any] = field(default_factory=dict)

    def visible_files(self) -> dict[str, str]:
        return {path: content for path, content in self.files.items() if not is_sensitive_path(path)}

    def mark_changed(self, path: str) -> None:
        if path not in self.changed_paths:
            self.changed_paths.append(path)
