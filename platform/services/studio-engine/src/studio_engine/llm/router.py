from __future__ import annotations

from studio_engine.config import get_settings


def profile_for_task(task_type: str, mode: str | None = None, *, complexity: str = "simple") -> str:
    settings = get_settings()
    normalized = (task_type or mode or "chat").lower()
    if normalized in ("chat", "greeting"):
        return settings.default_fast_profile
    if normalized in ("explain", "review", "debug", "debugging"):
        return settings.default_reasoning_profile
    if normalized in ("classify", "classifier", "mode"):
        return settings.default_classifier_profile
    if normalized in ("embedding", "embed"):
        return settings.default_embedding_profile
    if normalized in ("rerank", "reranker"):
        return settings.default_rerank_profile
    if normalized == "test":
        return settings.default_coding_profile
    if normalized in ("build", "terminal"):
        return settings.default_reasoning_profile if complexity == "complex" else settings.default_coding_profile
    return settings.default_chat_profile


def profile_for_mode(mode: str, *, complex_task: bool = False) -> str:
    if mode in ("chat",):
        return profile_for_task("chat", mode)
    if mode in ("explain", "review", "debug"):
        return profile_for_task("reasoning", mode)
    if mode == "test":
        return profile_for_task("test", mode)
    if mode == "terminal":
        return profile_for_task("fast", mode)
    return profile_for_task("build", mode, complexity="complex" if complex_task else "simple")
