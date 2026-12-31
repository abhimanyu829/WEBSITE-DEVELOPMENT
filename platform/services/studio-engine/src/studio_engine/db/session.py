from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from studio_engine.config import get_settings
from studio_engine.db.models import Base

logger = logging.getLogger("studio_engine.db")

_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None
_current_url: str | None = None


def _resolve_url(url: str | None = None) -> str:
    settings = get_settings()
    raw = url or settings.database_url
    if raw.startswith("sqlite") and ":memory:" not in raw:
        path_part = raw.split(":///", 1)[-1]
        if path_part and not path_part.startswith("/"):
            path = Path(path_part).expanduser()
            if not path.is_absolute():
                path = Path.cwd() / path
            path.parent.mkdir(parents=True, exist_ok=True)
            return f"sqlite+aiosqlite:///{path.as_posix()}"
    return raw


def get_engine(url: str | None = None) -> AsyncEngine:
    global _engine, _session_factory, _current_url
    resolved = _resolve_url(url)
    if _engine is None or _current_url != resolved:
        _engine = create_async_engine(resolved, future=True, pool_pre_ping=True)
        _session_factory = async_sessionmaker(_engine, expire_on_commit=False, class_=AsyncSession)
        _current_url = resolved
    return _engine


def get_session_factory(url: str | None = None) -> async_sessionmaker[AsyncSession]:
    get_engine(url)
    assert _session_factory is not None
    return _session_factory


async def init_db(url: str | None = None, create_tables: bool | None = None) -> None:
    settings = get_settings()
    engine = get_engine(url)
    should_create = settings.auto_create_tables if create_tables is None else create_tables
    if should_create:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
    logger.info("studio engine database ready (%s)", engine.url.render_as_string(hide_password=True))


async def dispose_db() -> None:
    global _engine, _session_factory, _current_url
    if _engine is not None:
        await _engine.dispose()
    _engine = None
    _session_factory = None
    _current_url = None


@asynccontextmanager
async def session_scope(url: str | None = None) -> AsyncIterator[AsyncSession]:
    factory = get_session_factory(url)
    async with factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise


async def get_session() -> AsyncIterator[AsyncSession]:
    factory = get_session_factory()
    async with factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise


def reset_engine_cache() -> None:
    global _engine, _session_factory, _current_url
    _engine = None
    _session_factory = None
    _current_url = None
