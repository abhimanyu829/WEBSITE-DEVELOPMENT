from __future__ import annotations

import base64
import hashlib
import uuid

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy import select

from studio_engine.api.deps import AuthError, get_current_claims, require_admin
from studio_engine.api.schemas import ProfileSyncRequest, TemplateIndexRequest
from studio_engine.db.models import StudioCodeChunk, StudioDependencyEdge, StudioSymbol, StudioTemplateFile, StudioTemplateVersion
from studio_engine.db.session import get_session_factory
from studio_engine.ingestion.embedder import Embedder
from studio_engine.ingestion.service import index_template_version
from studio_engine.ingestion.zip_processor import ZipSecurityError, process_zip_bytes
from studio_engine.llm.profiles import list_profiles, upsert_profile

router = APIRouter()


@router.post("/templates/{template_id}/index")
async def index_template(template_id: str, input: TemplateIndexRequest, claims: dict = Depends(get_current_claims)):
    require_admin(claims)
    if not input.files and not input.zip_base64:
        return JSONResponse({"error": {"code": "VALIDATION_ERROR", "message": "files or zip_base64 is required."}}, status_code=400)
    async with get_session_factory()() as session:
        try:
            zip_bytes = base64.b64decode(input.zip_base64) if input.zip_base64 else None
            if zip_bytes:
                archive = process_zip_bytes(zip_bytes)
                version_key = input.zip_storage_key or f"templates/{template_id}/v{input.version}/source.zip"
            else:
                archive = None
                version_key = input.zip_storage_key or f"templates/{template_id}/v{input.version}/source.zip"
            result = await index_template_version(session, template_id=template_id, version=input.version, zip_bytes=zip_bytes, files=input.files, zip_storage_key=version_key)
            await session.commit()
            return {
                "ok": True,
                "template_id": template_id,
                "template_version_id": result.template_version_id,
                "version": input.version,
                "status": result.status,
                "file_count": result.file_count,
                "chunk_count": result.chunk_count,
                "symbol_count": result.symbol_count,
                "dependency_count": result.dependency_count,
                "indexing_coverage": result.indexing_coverage,
                "languages": result.languages,
                "frameworks": result.frameworks,
                "duration_ms": result.duration_ms,
                "zip_sha256": archive.zip_sha256 if archive else hashlib.sha256(repr(sorted((input.files or {}).items())).encode()).hexdigest(),
            }
        except ZipSecurityError as exc:
            await session.rollback()
            return JSONResponse({"error": {"code": exc.code, "message": str(exc)}}, status_code=400)
        except Exception as exc:
            await session.rollback()
            return JSONResponse({"error": {"code": "INDEXING_FAILED", "message": f"Indexing failed: {type(exc).__name__}"}}, status_code=500)


@router.get("/templates/{template_id}/index/status")
async def index_status(template_id: str, claims: dict = Depends(get_current_claims)):
    async with get_session_factory()() as session:
        versions = (await session.execute(select(StudioTemplateVersion).where(StudioTemplateVersion.template_id == template_id).order_by(StudioTemplateVersion.version.desc()))).scalars().all()
        if not versions:
            return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Template index not found."}}, status_code=404)
        result = []
        for version in versions:
            files = (await session.execute(select(StudioTemplateFile).where(StudioTemplateFile.template_version_id == version.id))).scalars().all()
            chunks = (await session.execute(select(StudioCodeChunk).where(StudioCodeChunk.template_version_id == version.id))).scalars().all()
            symbols = (await session.execute(select(StudioSymbol).where(StudioSymbol.template_version_id == version.id))).scalars().all()
            edges = (await session.execute(select(StudioDependencyEdge).where(StudioDependencyEdge.template_version_id == version.id))).scalars().all()
            result.append({
                "id": version.id,
                "version": version.version,
                "status": version.status,
                "indexing_coverage": float(version.indexing_coverage or 0),
                "file_count": version.file_count,
                "chunk_count": len(chunks),
                "symbol_count": len(symbols),
                "dependency_count": len(edges),
                "languages": version.languages,
                "frameworks": version.frameworks,
                "indexing_errors": version.indexing_errors or [],
                "files": [{"path": f.path, "language": f.language, "size_bytes": f.size_bytes, "sha256": f.sha256} for f in files],
            })
        return {"template_id": template_id, "versions": result}


@router.get("/internal/profiles")
async def get_profiles(claims: dict = Depends(get_current_claims)):
    async with get_session_factory()() as session:
        profiles = await list_profiles(session)
        await session.commit()
        return {"profiles": [{"profile_key": p.profile_key, "display_name": p.display_name, "provider": p.provider, "model_id": p.model_id, "api_key_env_var": p.api_key_env_var, "max_context_tokens": p.max_context_tokens, "max_output_tokens": p.max_output_tokens, "supports_tools": p.supports_tools, "is_enabled": p.is_enabled, "health_status": p.health_status} for p in profiles]}


@router.post("/internal/profiles/sync")
async def sync_profiles(input: ProfileSyncRequest, claims: dict = Depends(get_current_claims)):
    require_admin(claims)
    async with get_session_factory()() as session:
        saved = []
        for payload in input.profiles:
            row = await upsert_profile(session, payload)
            saved.append({"profile_key": row.profile_key, "provider": row.provider, "model_id": row.model_id})
        await session.commit()
        return {"ok": True, "profiles": saved}
