from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.db.models import StudioCodeChunk, StudioDependencyEdge, StudioSymbol, StudioTemplateVersion
from studio_engine.memory.global_memory import GLOBAL_MEMORY_SUMMARY


async def load_template_memory(session: AsyncSession, template_version_id: str | None) -> str:
    if not template_version_id:
        return "No template version bound."
    version = (await session.execute(select(StudioTemplateVersion).where(StudioTemplateVersion.id == template_version_id))).scalar_one_or_none()
    if version is None:
        return "Template version metadata unavailable."
    files = (await session.execute(select(StudioCodeChunk.file_path).where(StudioCodeChunk.template_version_id == template_version_id).distinct())).scalars().all()
    symbols = (await session.execute(select(StudioSymbol.symbol_name, StudioSymbol.symbol_type).where(StudioSymbol.template_version_id == template_version_id).limit(40))).all()
    edges = (await session.execute(select(StudioDependencyEdge).where(StudioDependencyEdge.template_version_id == template_version_id).limit(40))).scalars().all()
    included_frameworks = version.frameworks or []
    included_languages = version.languages or {}
    return "\n".join([
        f"Template version {version.version} ({version.status}) frameworks={included_frameworks} languages={included_languages} files={len(files)}",
        "Symbols: " + ", ".join(f"{name}:{kind}" for name, kind in symbols[:30]),
        "Dependencies: " + ", ".join(f"{edge.from_path}->{edge.to_path}" for edge in edges[:20]),
        "Policies:\n" + GLOBAL_MEMORY_SUMMARY,
    ])
