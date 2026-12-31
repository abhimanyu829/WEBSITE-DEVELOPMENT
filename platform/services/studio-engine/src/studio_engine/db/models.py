"""SQLAlchemy 2.x models for the additive Studio Engine schema.

The mirrored production Postgres migration is 4737_studio_engine.sql. Tests run
the same logical schema on SQLite via aiosqlite; the GUID/JSON column types
adapt automatically.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Index, Integer, LargeBinary, Numeric, String, Text, UniqueConstraint, TypeDecorator
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def new_uuid() -> str:
    return str(uuid.uuid4())


class GUID(TypeDecorator):
    """Platform-independent UUID stored as text on SQLite and uuid on Postgres."""

    impl = String(36)
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            return dialect.type_descriptor(PG_UUID(as_uuid=False))
        return dialect.type_descriptor(String(36))

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        return str(value)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return str(value)


class JSONType(TypeDecorator):
    impl = JSON
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            return dialect.type_descriptor(JSONB())
        return dialect.type_descriptor(JSON())


class Base(DeclarativeBase):
    pass


class StudioTemplateVersion(Base):
    __tablename__ = "studio_template_versions"
    __table_args__ = (
        UniqueConstraint("template_id", "version", name="studio_template_versions_template_version_key"),
        Index("studio_template_versions_template_idx", "template_id"),
    )

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    template_id: Mapped[str] = mapped_column(GUID(), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="indexing")
    zip_storage_key: Mapped[str] = mapped_column(Text, nullable=False)
    zip_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    file_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    total_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    languages: Mapped[dict[str, Any]] = mapped_column(JSONType(), nullable=False, default=dict)
    frameworks: Mapped[list[str]] = mapped_column(JSONType(), nullable=False, default=list)
    dependency_manifest: Mapped[dict[str, Any] | None] = mapped_column(JSONType(), nullable=True)
    indexing_coverage: Mapped[float | None] = mapped_column(Numeric(5, 2), nullable=True)
    indexing_errors: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONType(), nullable=True)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioTemplateFile(Base):
    __tablename__ = "studio_template_files"
    __table_args__ = (
        UniqueConstraint("template_version_id", "path", name="studio_template_files_version_path_key"),
        Index("studio_template_files_version_idx", "template_version_id", "path"),
    )

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    template_version_id: Mapped[str] = mapped_column(GUID(), ForeignKey("studio_template_versions.id", ondelete="CASCADE"), nullable=False)
    path: Mapped[str] = mapped_column(Text, nullable=False)
    content: Mapped[str | None] = mapped_column(Text, nullable=True)
    binary_storage_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    language: Mapped[str | None] = mapped_column(String(40), nullable=True)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    is_binary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class StudioCodeChunk(Base):
    __tablename__ = "studio_code_chunks"
    __table_args__ = (
        Index("studio_code_chunks_template_file_idx", "template_version_id", "file_path"),
        Index("studio_code_chunks_workspace_file_idx", "workspace_id", "file_path"),
    )

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    template_version_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_template_versions.id", ondelete="CASCADE"), nullable=True)
    workspace_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_workspaces.id", ondelete="CASCADE"), nullable=True)
    file_path: Mapped[str] = mapped_column(Text, nullable=False)
    chunk_type: Mapped[str] = mapped_column(String(24), nullable=False, default="other")
    symbol_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    start_line: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    end_line: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    content_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    embedding: Mapped[list[float] | None] = mapped_column(JSONType(), nullable=True)
    language: Mapped[str | None] = mapped_column(String(40), nullable=True)
    tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioSymbol(Base):
    __tablename__ = "studio_symbols"
    __table_args__ = (
        Index("studio_symbols_template_file_idx", "template_version_id", "file_path"),
        Index("studio_symbols_workspace_file_idx", "workspace_id", "file_path"),
        Index("studio_symbols_name_idx", "symbol_name"),
    )

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    template_version_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_template_versions.id", ondelete="CASCADE"), nullable=True)
    workspace_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_workspaces.id", ondelete="CASCADE"), nullable=True)
    file_path: Mapped[str] = mapped_column(Text, nullable=False)
    symbol_name: Mapped[str] = mapped_column(String(200), nullable=False)
    symbol_type: Mapped[str] = mapped_column(String(24), nullable=False, default="function")
    signature: Mapped[str | None] = mapped_column(Text, nullable=True)
    start_line: Mapped[int | None] = mapped_column(Integer, nullable=True)
    end_line: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_exported: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioDependencyEdge(Base):
    __tablename__ = "studio_dependency_edges"
    __table_args__ = (
        Index("studio_dependency_edges_template_from_idx", "template_version_id", "from_path"),
        Index("studio_dependency_edges_workspace_from_idx", "workspace_id", "from_path"),
    )

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    template_version_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_template_versions.id", ondelete="CASCADE"), nullable=True)
    workspace_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_workspaces.id", ondelete="CASCADE"), nullable=True)
    from_path: Mapped[str] = mapped_column(Text, nullable=False)
    to_path: Mapped[str] = mapped_column(Text, nullable=False)
    edge_type: Mapped[str] = mapped_column(String(24), nullable=False, default="import")
    metadata_json: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType(), nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioWorkspace(Base):
    __tablename__ = "studio_workspaces"
    __table_args__ = (Index("studio_workspaces_org_status_idx", "org_id", "status"),)

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    project_id: Mapped[str] = mapped_column(GUID(), nullable=False, unique=True)
    org_id: Mapped[str] = mapped_column(GUID(), nullable=False)
    template_version_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_template_versions.id"), nullable=True)
    git_storage_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    current_revision: Mapped[str | None] = mapped_column(String(80), nullable=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="provisioning")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    last_activity_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class StudioWorkspaceFile(Base):
    __tablename__ = "studio_workspace_files"
    __table_args__ = (
        UniqueConstraint("workspace_id", "path", name="studio_workspace_files_workspace_path_key"),
        Index("studio_workspace_files_workspace_idx", "workspace_id", "path"),
    )

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    workspace_id: Mapped[str] = mapped_column(GUID(), ForeignKey("studio_workspaces.id", ondelete="CASCADE"), nullable=False)
    path: Mapped[str] = mapped_column(Text, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioSandboxBinding(Base):
    __tablename__ = "studio_sandbox_bindings"
    __table_args__ = (Index("studio_sandbox_bindings_workspace_status_idx", "workspace_id", "status"),)

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    workspace_id: Mapped[str] = mapped_column(GUID(), ForeignKey("studio_workspaces.id", ondelete="CASCADE"), nullable=False)
    provider_key: Mapped[str] = mapped_column(String(60), nullable=False)
    provider_sandbox_id: Mapped[str] = mapped_column(String(200), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="provisioning")
    workspace_dir: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_health_check_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioSandboxRecoveryEvent(Base):
    __tablename__ = "studio_sandbox_recovery_events"
    __table_args__ = (Index("studio_sandbox_recovery_events_workspace_idx", "workspace_id", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[str] = mapped_column(GUID(), nullable=False)
    old_sandbox_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    new_sandbox_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    recovery_latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    succeeded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    error_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioAgentRun(Base):
    """Maps onto the existing Phase 47 studio_agent_runs table with additive columns."""

    __tablename__ = "studio_agent_runs"
    __table_args__ = (
        Index("studio_agent_runs_project_created_idx", "project_id", "created_at"),
        Index("studio_agent_runs_org_created_idx", "org_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    org_id: Mapped[str] = mapped_column(GUID(), nullable=False)
    project_id: Mapped[str] = mapped_column(GUID(), nullable=False)
    workspace_id: Mapped[str | None] = mapped_column(GUID(), nullable=True)
    conversation_id: Mapped[str | None] = mapped_column(GUID(), nullable=True)
    user_message_id: Mapped[str | None] = mapped_column(GUID(), nullable=True)
    session_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    generation_run_id: Mapped[str | None] = mapped_column(GUID(), nullable=True)
    user_id: Mapped[str | None] = mapped_column(GUID(), nullable=True)
    model_id: Mapped[str | None] = mapped_column(String(160), nullable=True)
    model_profile: Mapped[str | None] = mapped_column(String(60), nullable=True)
    model_provider: Mapped[str | None] = mapped_column(String(120), nullable=True)
    user_prompt: Mapped[str] = mapped_column(Text, nullable=False)
    task_type: Mapped[str | None] = mapped_column(String(60), nullable=True)
    mode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    mode_confidence: Mapped[float | None] = mapped_column(Numeric(4, 3), nullable=True)
    intent_signals: Mapped[dict[str, Any] | None] = mapped_column(JSONType(), nullable=True)
    plan: Mapped[dict[str, Any]] = mapped_column(JSONType(), nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    stages: Mapped[list[dict[str, Any]]] = mapped_column(JSONType(), nullable=False, default=list)
    tool_calls: Mapped[list[dict[str, Any]]] = mapped_column(JSONType(), nullable=False, default=list)
    verification: Mapped[dict[str, Any]] = mapped_column(JSONType(), nullable=False, default=dict)
    token_usage: Mapped[dict[str, Any]] = mapped_column(JSONType(), nullable=False, default=dict)
    token_input: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    token_output: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cost_usd: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(80), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioToolCall(Base):
    __tablename__ = "studio_tool_calls"
    __table_args__ = (Index("studio_tool_calls_run_idx", "agent_run_id"),)

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    agent_run_id: Mapped[str] = mapped_column(GUID(), ForeignKey("studio_agent_runs.id", ondelete="CASCADE"), nullable=False)
    tool_name: Mapped[str] = mapped_column(String(80), nullable=False)
    input: Mapped[dict[str, Any]] = mapped_column(JSONType(), nullable=False, default=dict)
    output: Mapped[dict[str, Any] | None] = mapped_column(JSONType(), nullable=True)
    success: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(80), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioMemory(Base):
    __tablename__ = "studio_memories"
    __table_args__ = (Index("studio_memories_workspace_tier_idx", "workspace_id", "tier"),)

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    tier: Mapped[str] = mapped_column(String(20), nullable=False)
    workspace_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_workspaces.id", ondelete="CASCADE"), nullable=True)
    template_version_id: Mapped[str | None] = mapped_column(GUID(), ForeignKey("studio_template_versions.id", ondelete="CASCADE"), nullable=True)
    conversation_id: Mapped[str | None] = mapped_column(GUID(), nullable=True)
    memory_key: Mapped[str] = mapped_column(String(200), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    embedding: Mapped[list[float] | None] = mapped_column(JSONType(), nullable=True)
    importance: Mapped[float] = mapped_column(Numeric(4, 3), nullable=False, default=0.5)
    access_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_accessed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioFeedback(Base):
    __tablename__ = "studio_feedback"

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    agent_run_id: Mapped[str] = mapped_column(GUID(), ForeignKey("studio_agent_runs.id", ondelete="CASCADE"), nullable=False)
    rating: Mapped[str] = mapped_column(String(20), nullable=False)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioLlmProfile(Base):
    __tablename__ = "studio_llm_profiles"

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    profile_key: Mapped[str] = mapped_column(String(60), nullable=False, unique=True)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
    provider: Mapped[str] = mapped_column(String(60), nullable=False)
    model_id: Mapped[str] = mapped_column(String(160), nullable=False)
    base_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    api_key_env_var: Mapped[str] = mapped_column(String(120), nullable=False)
    max_context_tokens: Mapped[int] = mapped_column(Integer, nullable=False)
    max_output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=4096)
    supports_tools: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    supports_vision: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    supports_streaming: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    supports_json_mode: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    cost_per_1k_input: Mapped[float] = mapped_column(Numeric(10, 6), nullable=False, default=0)
    cost_per_1k_output: Mapped[float] = mapped_column(Numeric(10, 6), nullable=False, default=0)
    timeout_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=60000)
    max_retries: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    health_status: Mapped[str] = mapped_column(String(20), nullable=False, default="unknown")
    last_health_check_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioLlmUsageEvent(Base):
    __tablename__ = "studio_llm_usage_events"
    __table_args__ = (Index("studio_llm_usage_events_workspace_idx", "workspace_id", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[str | None] = mapped_column(GUID(), nullable=True)
    agent_run_id: Mapped[str | None] = mapped_column(GUID(), nullable=True)
    profile_key: Mapped[str] = mapped_column(String(60), nullable=False)
    model_id: Mapped[str] = mapped_column(String(160), nullable=False)
    token_input: Mapped[int | None] = mapped_column(Integer, nullable=True)
    token_output: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cost_usd: Mapped[float | None] = mapped_column(Numeric(10, 6), nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str | None] = mapped_column(String(20), nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(80), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class StudioAgentCheckpoint(Base):
    __tablename__ = "studio_agent_checkpoints"
    __table_args__ = (Index("studio_agent_checkpoints_run_idx", "agent_run_id", "step"),)

    id: Mapped[str] = mapped_column(GUID(), primary_key=True, default=new_uuid)
    agent_run_id: Mapped[str] = mapped_column(GUID(), ForeignKey("studio_agent_runs.id", ondelete="CASCADE"), nullable=False)
    node: Mapped[str] = mapped_column(String(80), nullable=False)
    step: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    state: Mapped[dict[str, Any]] = mapped_column(JSONType(), nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
