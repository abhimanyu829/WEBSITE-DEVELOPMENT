from __future__ import annotations

import hashlib
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.db.models import StudioWorkspaceFile, utcnow
from studio_engine.security.path_policy import assert_safe_write


async def read_canonical_files(session: AsyncSession, workspace_id: str) -> dict[str, str]:
    rows = (await session.execute(select(StudioWorkspaceFile).where(StudioWorkspaceFile.workspace_id == workspace_id).order_by(StudioWorkspaceFile.path))).scalars().all()
    return {row.path: row.content for row in rows}


async def write_canonical_files(session: AsyncSession, workspace_id: str, files: dict[str, str]) -> list[str]:
    existing_rows = (await session.execute(select(StudioWorkspaceFile).where(StudioWorkspaceFile.workspace_id == workspace_id))).scalars().all()
    existing = {row.path: row for row in existing_rows}
    changed: list[str] = []
    now = utcnow()
    for path, content in files.items():
        safe_path = assert_safe_write(path)
        sha = hashlib.sha256(content.encode("utf-8")).hexdigest()
        row = existing.get(safe_path)
        if row is None:
            session.add(StudioWorkspaceFile(workspace_id=workspace_id, path=safe_path, content=content, sha256=sha, size_bytes=len(content.encode("utf-8")), updated_at=now))
            changed.append(safe_path)
        elif row.sha256 != sha or row.content != content:
            row.content = content
            row.sha256 = sha
            row.size_bytes = len(content.encode("utf-8"))
            row.updated_at = now
            changed.append(safe_path)
    for path, row in existing.items():
        if path not in files:
            await session.delete(row)
            changed.append(path)
    await session.flush()
    return changed
