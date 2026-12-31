from __future__ import annotations

import re
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.memory.conversation_memory import retrieve_conversation_memory, store_conversation_memory
from studio_engine.memory.global_memory import GLOBAL_MEMORY_SUMMARY
from studio_engine.memory.template_memory import load_template_memory
from studio_engine.memory.workspace_memory import retrieve_workspace_memory, store_workspace_memory


async def build_memory_context(
    session: AsyncSession,
    *,
    workspace_id: str,
    template_version_id: str | None,
    conversation_id: str | None,
    query: str,
    max_tokens: int = 5000,
) -> dict[str, Any]:
    template_summary = await load_template_memory(session, template_version_id)
    workspace_rows = await retrieve_workspace_memory(session, workspace_id=workspace_id, query=query, limit=5)
    conversation_rows = await retrieve_conversation_memory(session, workspace_id=workspace_id, conversation_id=conversation_id, limit=6) if conversation_id else []
    sections = [
        ("global", GLOBAL_MEMORY_SUMMARY),
        ("template", template_summary),
        ("workspace", "\n".join(f"- {row.memory_key}: {row.content}" for row in workspace_rows)),
        ("conversation", "\n".join(f"- {row.memory_key}: {row.content}" for row in conversation_rows)),
    ]
    content_parts: list[str] = []
    used_chars = 0
    budget_chars = max_tokens * 4
    for tier, text in sections:
        if not text:
            continue
        trimmed = text[: max(0, budget_chars - used_chars)]
        content_parts.append(f"[{tier}]\n{trimmed}")
        used_chars += len(trimmed)
        if used_chars >= budget_chars:
            break
    return {
        "tiers": {"global": GLOBAL_MEMORY_SUMMARY, "template": template_summary, "workspace": [row.content for row in workspace_rows], "conversation": [row.content for row in conversation_rows]},
        "content": "\n\n".join(content_parts),
        "workspace_ids": [row.id for row in workspace_rows],
        "conversation_ids": [row.id for row in conversation_rows],
    }


async def write_memory_after_commit(
    session: AsyncSession,
    *,
    workspace_id: str,
    conversation_id: str | None,
    prompt: str,
    changed_paths: list[str],
    summary: str,
) -> list[dict[str, str]]:
    insights: list[tuple[str, str]] = []
    lowered = prompt.lower()
    if "tailwind" in lowered:
        insights.append(("preference:styling", "User prefers Tailwind CSS."))
    if "prisma" in lowered:
        insights.append(("decision:database", "User prefers Prisma for database access."))
    if "clerk" in lowered:
        insights.append(("decision:auth", "User uses Clerk for authentication."))
    if changed_paths:
        insights.append(("last_change", f"Changed {', '.join(changed_paths[:10])}: {summary[:240]}"))
    color_match = re.search(r"(?:background|header|color).*(black|white|#[0-9a-fA-F]{3,6})", lowered)
    if color_match:
        insights.append(("preference:color", f"User requested {color_match.group(1)} styling."))
    saved: list[dict[str, str]] = []
    for key, content in insights:
        await store_workspace_memory(session, workspace_id=workspace_id, key=key, content=content, importance=0.65 if key != "last_change" else 0.4)
        saved.append({"tier": "workspace", "key": key})
    if conversation_id:
        await store_conversation_memory(session, workspace_id=workspace_id, conversation_id=conversation_id, key=f"turn:{len(changed_paths)}:{abs(hash(prompt)) % 100000}", content=f"User: {prompt[:400]}\nAssistant: {summary[:400]}")
        saved.append({"tier": "conversation", "key": "turn"})
    return saved
