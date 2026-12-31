from __future__ import annotations

from fastapi import APIRouter
from sqlalchemy import select, text

from studio_engine.config import get_settings
from studio_engine.db.models import StudioLlmProfile
from studio_engine.db.session import get_session_factory
from studio_engine.llm.profiles import ensure_default_profiles
from studio_engine.llm.health import check_all_health
from studio_engine.observability.metrics import render_metrics
from studio_engine.sandbox.providers.http import provider_from_environment

router = APIRouter()


@router.get("/health")
async def health():
    return {"status": "ok", "service": "studio-engine", "version": "1.0.0"}


@router.get("/health/ready")
async def health_ready():
    settings = get_settings()
    checks: dict[str, dict] = {}
    ok = True
    try:
        async with get_session_factory()() as session:
            await session.execute(text("SELECT 1"))
            checks["database"] = {"status": "ok"}
            await ensure_default_profiles(session)
            await check_all_health(session)
            profiles = (await session.execute(select(StudioLlmProfile))).scalars().all()
            configured = [profile.profile_key for profile in profiles if profile.is_enabled and profile.provider in ("local", "local-hash") or profile.is_enabled and bool(profile.api_key_env_var)]
            checks["providers"] = {"status": "ok" if configured else "degraded", "profiles": len(profiles)}
            await session.commit()
    except Exception as exc:
        ok = False
        checks["database"] = {"status": "error", "error": type(exc).__name__}
    try:
        sandbox_health = await provider_from_environment().health()
        checks["sandbox"] = {"status": "ok" if sandbox_health.get("ok") else "degraded", "provider": sandbox_health.get("provider")}
    except Exception as exc:
        checks["sandbox"] = {"status": "degraded", "error": type(exc).__name__}
    from fastapi.responses import JSONResponse
    return JSONResponse({"status": "ready" if ok else "not_ready", "checks": checks, "environment": settings.environment}, status_code=200 if ok else 503)


@router.get("/metrics")
async def metrics():
    from fastapi.responses import Response
    body, content_type = render_metrics()
    return Response(content=body, media_type=content_type)
