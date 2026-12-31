from __future__ import annotations

import os
from datetime import datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.llm.profiles import list_profiles
from studio_engine.db.models import StudioLlmProfile


async def check_profile_health(session: AsyncSession, profile: StudioLlmProfile) -> dict:
    configured = profile.provider in ("local", "local-hash") or bool(os.environ.get(profile.api_key_env_var))
    status = "healthy" if configured else "down"
    profile.health_status = status
    profile.last_health_check_at = datetime.now(timezone.utc)
    await session.flush()
    return {"profile_key": profile.profile_key, "provider": profile.provider, "configured": configured, "health_status": status}


async def check_all_health(session: AsyncSession) -> list[dict]:
    profiles = await list_profiles(session)
    return [await check_profile_health(session, profile) for profile in profiles]
