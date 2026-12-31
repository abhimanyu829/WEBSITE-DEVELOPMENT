from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.db.models import StudioMemory, utcnow
from studio_engine.ingestion.embedder import Embedder, cosine_similarity


async def store_workspace_memory(session: AsyncSession, *, workspace_id: str, key: str, content: str, importance: float = 0.5) -> StudioMemory:
    embedder = Embedder()
    existing = (await session.execute(select(StudioMemory).where(StudioMemory.workspace_id == workspace_id, StudioMemory.tier == "workspace", StudioMemory.memory_key == key))).scalar_one_or_none()
    if existing is not None:
        existing.content = content
        existing.embedding = embedder.embed_text(content)
        existing.importance = max(float(existing.importance or 0), importance)
        await session.flush()
        return existing
    row = StudioMemory(tier="workspace", workspace_id=workspace_id, memory_key=key[:200], content=content, embedding=embedder.embed_text(content), importance=importance)
    session.add(row)
    await session.flush()
    return row


async def retrieve_workspace_memory(session: AsyncSession, *, workspace_id: str, query: str, limit: int = 5) -> list[StudioMemory]:
    rows = (await session.execute(select(StudioMemory).where(StudioMemory.workspace_id == workspace_id, StudioMemory.tier == "workspace"))).scalars().all()
    if not rows:
        return []
    embedder = Embedder()
    query_vector = embedder.embed_text(query)
    scored = []
    for row in rows:
        score = cosine_similarity(query_vector, row.embedding) * (0.5 + 0.5 * float(row.importance or 0.5))
        scored.append((score, row))
    scored.sort(key=lambda item: item[0], reverse=True)
    selected = [row for _, row in scored[:limit]]
    for row in selected:
        row.access_count = int(row.access_count or 0) + 1
        row.last_accessed_at = utcnow()
    await session.flush()
    return selected
