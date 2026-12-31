from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.db.models import StudioLlmProfile, utcnow

DEFAULT_PROFILES: list[dict[str, Any]] = [
    {"profile_key": "chat", "display_name": "Studio Chat", "provider": "local", "model_id": "studio-local-chat", "api_key_env_var": "STUDIO_ENGINE_CHAT_API_KEY", "max_context_tokens": 32000, "max_output_tokens": 2048, "supports_tools": False, "supports_streaming": True, "supports_json_mode": True, "cost_per_1k_input": 0, "cost_per_1k_output": 0},
    {"profile_key": "coding", "display_name": "Studio Coding", "provider": "local", "model_id": "studio-local-coding", "api_key_env_var": "STUDIO_ENGINE_CODING_API_KEY", "max_context_tokens": 32000, "max_output_tokens": 4096, "supports_tools": True, "supports_streaming": True, "supports_json_mode": True, "cost_per_1k_input": 0, "cost_per_1k_output": 0},
    {"profile_key": "reasoning", "display_name": "Studio Reasoning", "provider": "local", "model_id": "studio-local-reasoning", "api_key_env_var": "STUDIO_ENGINE_REASONING_API_KEY", "max_context_tokens": 128000, "max_output_tokens": 8192, "supports_tools": True, "supports_streaming": True, "supports_json_mode": True, "cost_per_1k_input": 0, "cost_per_1k_output": 0},
    {"profile_key": "fast", "display_name": "Studio Fast", "provider": "local", "model_id": "studio-local-fast", "api_key_env_var": "STUDIO_ENGINE_FAST_API_KEY", "max_context_tokens": 8000, "max_output_tokens": 1024, "supports_tools": False, "supports_streaming": True, "supports_json_mode": True, "cost_per_1k_input": 0, "cost_per_1k_output": 0},
    {"profile_key": "classifier", "display_name": "Studio Mode Classifier", "provider": "local", "model_id": "studio-local-classifier", "api_key_env_var": "STUDIO_ENGINE_CLASSIFIER_API_KEY", "max_context_tokens": 4000, "max_output_tokens": 256, "supports_tools": False, "supports_streaming": False, "supports_json_mode": True, "cost_per_1k_input": 0, "cost_per_1k_output": 0},
    {"profile_key": "embedding", "display_name": "Studio Embedding", "provider": "local-hash", "model_id": "local-hash-1536", "api_key_env_var": "STUDIO_ENGINE_EMBEDDING_API_KEY", "max_context_tokens": 8192, "max_output_tokens": 0, "supports_tools": False, "supports_streaming": False, "supports_json_mode": False, "cost_per_1k_input": 0, "cost_per_1k_output": 0},
    {"profile_key": "rerank", "display_name": "Studio Reranker", "provider": "local", "model_id": "lexical-reranker", "api_key_env_var": "STUDIO_ENGINE_RERANK_API_KEY", "max_context_tokens": 8192, "max_output_tokens": 0, "supports_tools": False, "supports_streaming": False, "supports_json_mode": False, "cost_per_1k_input": 0, "cost_per_1k_output": 0},
]


async def ensure_default_profiles(session: AsyncSession) -> list[StudioLlmProfile]:
    existing_rows = (await session.execute(select(StudioLlmProfile))).scalars().all()
    existing = {row.profile_key for row in existing_rows}
    created = list(existing_rows)
    for definition in DEFAULT_PROFILES:
        if definition["profile_key"] in existing:
            continue
        now = utcnow()
        row = StudioLlmProfile(**definition, health_status="healthy" if definition["provider"] in ("local", "local-hash") else "unknown", is_enabled=True, created_at=now, updated_at=now)
        session.add(row)
        created.append(row)
    await session.flush()
    return sorted(created, key=lambda row: (row.profile_key != "chat", row.profile_key))


async def get_profile(session: AsyncSession, profile_key: str) -> StudioLlmProfile | None:
    await ensure_default_profiles(session)
    return (await session.execute(select(StudioLlmProfile).where(StudioLlmProfile.profile_key == profile_key))).scalar_one_or_none()


async def list_profiles(session: AsyncSession) -> list[StudioLlmProfile]:
    return await ensure_default_profiles(session)


async def upsert_profile(session: AsyncSession, payload: dict[str, Any]) -> StudioLlmProfile:
    await ensure_default_profiles(session)
    profile_key = str(payload.get("profile_key") or payload.get("profileKey") or "").strip()
    if not profile_key:
        raise ValueError("profile_key is required")
    row = (await session.execute(select(StudioLlmProfile).where(StudioLlmProfile.profile_key == profile_key))).scalar_one_or_none()
    now = utcnow()
    allowed = {
        "display_name": str(payload.get("display_name") or payload.get("displayName") or profile_key),
        "provider": str(payload.get("provider") or "local"),
        "model_id": str(payload.get("model_id") or payload.get("modelId") or profile_key),
        "base_url": payload.get("base_url") or payload.get("baseUrl"),
        "api_key_env_var": str(payload.get("api_key_env_var") or payload.get("apiKeyEnvVar") or f"STUDIO_ENGINE_{profile_key.upper()}_API_KEY"),
        "max_context_tokens": int(payload.get("max_context_tokens") or payload.get("maxContextTokens") or 32000),
        "max_output_tokens": int(payload.get("max_output_tokens") or payload.get("maxOutputTokens") or 4096),
        "supports_tools": bool(payload.get("supports_tools", payload.get("supportsTools", False))),
        "supports_vision": bool(payload.get("supports_vision", payload.get("supportsVision", False))),
        "supports_streaming": bool(payload.get("supports_streaming", payload.get("supportsStreaming", True))),
        "supports_json_mode": bool(payload.get("supports_json_mode", payload.get("supportsJsonMode", False))),
        "cost_per_1k_input": float(payload.get("cost_per_1k_input") or payload.get("costPer1kInput") or 0),
        "cost_per_1k_output": float(payload.get("cost_per_1k_output") or payload.get("costPer1kOutput") or 0),
        "timeout_ms": int(payload.get("timeout_ms") or payload.get("timeoutMs") or 60000),
        "max_retries": int(payload.get("max_retries") or payload.get("maxRetries") or 2),
        "is_enabled": bool(payload.get("is_enabled", payload.get("isEnabled", True))),
        "updated_at": now,
    }
    if row is None:
        row = StudioLlmProfile(profile_key=profile_key, health_status="unknown", created_at=now, **allowed)
        session.add(row)
    else:
        for key, value in allowed.items():
            setattr(row, key, value)
        row.health_status = "unknown"
    await session.flush()
    return row
