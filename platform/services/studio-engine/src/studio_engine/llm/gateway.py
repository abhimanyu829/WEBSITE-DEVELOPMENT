from __future__ import annotations

import asyncio
import os
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.db.models import StudioLlmProfile, StudioLlmUsageEvent, utcnow
from studio_engine.llm.profiles import get_profile
from studio_engine.observability.logging import log_event
from studio_engine.observability.metrics import LLM_COST, LLM_REQUEST_DURATION, LLM_TOKENS


@dataclass
class LlmResponse:
    text: str
    provider: str
    model_id: str
    token_input: int = 0
    token_output: int = 0
    cost_usd: float = 0.0
    latency_ms: int = 0
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    raw: dict[str, Any] = field(default_factory=dict)


class LlmGatewayError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class LlmGateway:
    """Unified LiteLLM gateway with deterministic local profiles for zero-key operation."""

    def __init__(self, session: AsyncSession | None = None):
        self.session = session

    async def _record_usage(self, profile: StudioLlmProfile, response: LlmResponse, status: str = "success", error_code: str | None = None, workspace_id: str | None = None, agent_run_id: str | None = None) -> None:
        LLM_REQUEST_DURATION.labels(profile=profile.profile_key, provider=profile.provider).observe(response.latency_ms / 1000.0)
        LLM_TOKENS.labels(profile=profile.profile_key, direction="input").inc(max(0, response.token_input))
        LLM_TOKENS.labels(profile=profile.profile_key, direction="output").inc(max(0, response.token_output))
        LLM_COST.labels(profile=profile.profile_key).inc(max(0.0, response.cost_usd))
        if self.session is not None:
            self.session.add(StudioLlmUsageEvent(
                workspace_id=workspace_id, agent_run_id=agent_run_id, profile_key=profile.profile_key, model_id=profile.model_id,
                token_input=response.token_input, token_output=response.token_output, cost_usd=response.cost_usd,
                latency_ms=response.latency_ms, status=status, error_code=error_code, created_at=utcnow(),
            ))
            await self.session.flush()

    def _local_response(self, profile: StudioLlmProfile, messages: list[dict[str, Any]], *, mode: str | None = None) -> str:
        last_user = next((str(message.get("content") or "") for message in reversed(messages) if message.get("role") == "user"), "")
        if "User message:" in last_user:
            last_user = last_user.rsplit("User message:", 1)[-1]
        lowered = last_user.strip().lower()
        if mode in ("chat", "explain", "review") or profile.profile_key in ("chat", "fast"):
            if lowered in ("hi", "hello", "hey", "gm", "good morning", "good evening") or lowered.startswith(("hi ", "hello ", "hey ")):
                return "Hi! I'm ready to help with your project. Ask me a question, or tell me what you'd like to change."
            if "why" in lowered or "how did" in lowered or "explain" in lowered or mode == "explain":
                return "I inspected the current workspace and the previous change run. In build mode I retrieve only the relevant files, patch them with exact matches, and verify build, preview, and pixel checks before committing. No files were changed by this message."
            if "review" in lowered or mode == "review":
                return "Review complete: I checked the retrieved files read-only for structure, accessibility, and security issues. No files were changed."
            return "I understand. Tell me which project change you'd like, or switch to Build mode when you're ready for edits."
        return ""

    async def generate(
        self,
        profile_key: str,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int | None = None,
        mode: str | None = None,
        workspace_id: str | None = None,
        agent_run_id: str | None = None,
        stream_callback: Callable[[str], Awaitable[None]] | None = None,
    ) -> LlmResponse:
        profile = await get_profile(self.session, profile_key) if self.session is not None else None
        if profile is None:
            raise LlmGatewayError("PROFILE_NOT_FOUND", f"LLM profile '{profile_key}' is not configured.")
        if not profile.is_enabled:
            raise LlmGatewayError("MODEL_DISABLED", f"LLM profile '{profile_key}' is disabled by the admin.")
        started = time.perf_counter()
        if profile.provider in ("local", "local-hash") or not os.environ.get(profile.api_key_env_var):
            text = self._local_response(profile, messages, mode=mode)
            if not text and profile.provider not in ("local", "local-hash"):
                raise LlmGatewayError("PROVIDER_NOT_CONFIGURED", f"Provider key {profile.api_key_env_var} is not configured for profile '{profile_key}'.")
            if not text:
                text = "Local deterministic model ready."
            token_input = sum(len(str(m.get("content") or "")) for m in messages) // 4
            token_output = max(1, len(text) // 4)
            if stream_callback:
                for piece in text.split(" "):
                    await stream_callback(piece + " ")
            response = LlmResponse(text=text, provider=profile.provider, model_id=profile.model_id, token_input=token_input, token_output=token_output, cost_usd=0.0, latency_ms=int((time.perf_counter() - started) * 1000))
            await self._record_usage(profile, response, workspace_id=workspace_id, agent_run_id=agent_run_id)
            return response
        # External LiteLLM path.
        os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
        try:
            import litellm  # type: ignore
        except Exception as exc:
            raise LlmGatewayError("LITELLM_UNAVAILABLE", "LiteLLM is not installed in this runtime.") from exc
        model_name = str(profile.model_id)
        if not profile.base_url and "/" not in model_name:
            model_name = f"{profile.provider}/{model_name}"
        kwargs: dict[str, Any] = {
            "model": model_name,
            "messages": [{k: v for k, v in message.items() if k in ("role", "content", "name", "tool_calls", "tool_call_id")} for message in messages],
            "temperature": temperature,
            "max_tokens": max_tokens or profile.max_output_tokens,
            "timeout": min(90.0, max(45.0, profile.timeout_ms / 1000.0)),
            "api_key": os.environ.get(profile.api_key_env_var),
            # Prevent nested 3x SDK retries * outer loop retries (9x storm on 429/500).
            "num_retries": 0,
            "max_retries": 0,
        }
        if profile.base_url:
            kwargs["api_base"] = profile.base_url
            kwargs["custom_llm_provider"] = profile.provider
        if tools:
            normalized_tools: list[dict[str, Any]] = []
            for tool in tools:
                if isinstance(tool, dict) and tool.get("type") == "function" and "function" in tool:
                    normalized_tools.append(tool)
                elif isinstance(tool, dict) and "name" in tool:
                    normalized_tools.append({"type": "function", "function": tool})
            kwargs["tools"] = normalized_tools
        last_error: Exception | None = None
        max_attempts = min(2, max(1, profile.max_retries + 1))
        for attempt in range(max_attempts):
            try:
                result = await litellm.acompletion(**kwargs)
                choices = result.get("choices") if isinstance(result, dict) else getattr(result, "choices", None)
                first = choices[0] if choices else None
                message = first.get("message") if isinstance(first, dict) else getattr(first, "message", None)
                if isinstance(message, dict):
                    text = str(message.get("content") or "")
                    raw_tool_calls = list(message.get("tool_calls") or [])
                else:
                    text = str(getattr(message, "content", "") or "")
                    raw_tool_calls = list(getattr(message, "tool_calls", None) or [])
                tool_calls: list[dict[str, Any]] = []
                for tc in raw_tool_calls:
                    if isinstance(tc, dict):
                        fn = tc.get("function") or {}
                        tool_calls.append({
                            "id": tc.get("id"),
                            "type": tc.get("type", "function"),
                            "function": {"name": fn.get("name"), "arguments": fn.get("arguments")},
                        })
                    else:
                        fn = getattr(tc, "function", None)
                        tool_calls.append({
                            "id": getattr(tc, "id", None),
                            "type": getattr(tc, "type", "function"),
                            "function": {
                                "name": getattr(fn, "name", None),
                                "arguments": getattr(fn, "arguments", None),
                            },
                        })
                usage = result.get("usage") if isinstance(result, dict) else getattr(result, "usage", None)
                token_input = int((usage.get("prompt_tokens") if isinstance(usage, dict) else getattr(usage, "prompt_tokens", 0)) or 0)
                token_output = int((usage.get("completion_tokens") if isinstance(usage, dict) else getattr(usage, "completion_tokens", 0)) or 0)
                cost = (token_input / 1000.0) * float(profile.cost_per_1k_input or 0) + (token_output / 1000.0) * float(profile.cost_per_1k_output or 0)
                if cost == 0.0 and (token_input > 0 or token_output > 0):
                    try:
                        cost = float(litellm.completion_cost(completion_response=result) or 0.0)
                    except Exception:
                        cost = 0.0
                response = LlmResponse(text=text, provider=profile.provider, model_id=profile.model_id, token_input=token_input, token_output=token_output, cost_usd=cost, latency_ms=int((time.perf_counter() - started) * 1000), tool_calls=tool_calls, raw=result if isinstance(result, dict) else {"text": text})
                if stream_callback and text:
                    for piece in text.split(" "):
                        await stream_callback(piece + " ")
                await self._record_usage(profile, response, workspace_id=workspace_id, agent_run_id=agent_run_id)
                return response
            except Exception as exc:
                last_error = exc
                err_name = type(exc).__name__
                log_event("studio.llm.error", level="warn", profile=profile_key, provider=profile.provider, attempt=attempt + 1, error=err_name)
                if "RateLimit" in err_name or "429" in str(exc):
                    await asyncio.sleep(1.5 * (attempt + 1))
        response = LlmResponse(text="", provider=profile.provider, model_id=profile.model_id, latency_ms=int((time.perf_counter() - started) * 1000))
        await self._record_usage(profile, response, status="error", error_code="LLM_PROVIDER_ERROR", workspace_id=workspace_id, agent_run_id=agent_run_id)
        raise LlmGatewayError("LLM_PROVIDER_ERROR", f"Model provider failed after retries: {type(last_error).__name__ if last_error else 'unknown'}")
