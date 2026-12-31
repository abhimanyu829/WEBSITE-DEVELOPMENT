from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class ChatRequest(BaseModel):
    project_id: str
    message: str = Field(min_length=1, max_length=20000)
    conversation_id: str | None = None
    session_id: str | None = None
    mode: str = "auto"
    locked_mode: str | None = None
    files: dict[str, str] | None = None
    template_version_id: str | None = None
    model_profile: str | None = None
    model_config_id: str | None = None
    edits_remaining: int | None = None
    history: list[dict[str, Any]] | None = None
    task_id: str | None = None


class AgentTaskRequest(ChatRequest):
    pass


class WorkspaceSyncRequest(BaseModel):
    files: dict[str, str] | None = None
    template_version_id: str | None = None
    message: str | None = None


class PreviewSessionRequest(BaseModel):
    viewport: str = "desktop"
    files: dict[str, str] | None = None


class TerminalRunRequest(BaseModel):
    command: str | list[str]
    cwd: str = "/workspace"
    timeout_ms: int = 60000


class TemplateIndexRequest(BaseModel):
    version: int = 1
    files: dict[str, str] | None = None
    zip_base64: str | None = None
    zip_storage_key: str | None = None
    template_id: str | None = None


class ProfileSyncRequest(BaseModel):
    profiles: list[dict[str, Any]]


class FeedbackRequest(BaseModel):
    rating: str = Field(pattern="^(good|not_quite)$")
    comment: str | None = None
