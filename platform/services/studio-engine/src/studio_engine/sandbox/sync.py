from __future__ import annotations

from studio_engine.sandbox.providers.base import SandboxProvider


async def sync_canonical_files(provider: SandboxProvider, sandbox_id: str, files: dict[str, str], *, org_id: str | None = None, project_id: str | None = None) -> dict:
    await provider.sync_files(sandbox_id, files, org_id=org_id, project_id=project_id)
    return {"sandbox_id": sandbox_id, "synced_files": len(files), "total_bytes": sum(len(v.encode("utf-8")) for v in files.values())}
