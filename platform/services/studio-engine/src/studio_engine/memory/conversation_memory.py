from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.db.models import StudioMemory


async def store_conversation_memory(session: AsyncSession, *, workspace_id: str, conversation_id: str, key: str, content: str) -> StudioMemory:
    row = StudioMemory(tier="conversation", workspace_id=workspace_id, conversation_id=conversation_id, memory_key=key[:200], content=content, importance=0.6)
    session.add(row)
    await session.flush()
    return row


async def retrieve_conversation_memory(session: AsyncSession, *, workspace_id: str, conversation_id: str, limit: int = 10) -> list[StudioMemory]:
    rows = (await session.execute(select(StudioMemory).where(StudioMemory.workspace_id == workspace_id, StudioMemory.tier == "conversation", StudioMemory.conversation_id == conversation_id).order_by(StudioMemory.created_at.desc()).limit(limit))).scalars().all()
    return list(reversed(rows))
