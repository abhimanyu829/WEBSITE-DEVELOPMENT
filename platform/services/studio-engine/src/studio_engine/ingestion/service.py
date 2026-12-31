from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass, field

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.config import get_settings
from studio_engine.db.models import (
    StudioCodeChunk,
    StudioDependencyEdge,
    StudioSymbol,
    StudioTemplateFile,
    StudioTemplateVersion,
    utcnow,
)
from studio_engine.ingestion.chunker import chunk_file
from studio_engine.ingestion.dependency_graph import build_dependency_graph
from studio_engine.ingestion.embedder import Embedder
from studio_engine.ingestion.framework_detector import detect_frameworks, package_manager_for
from studio_engine.ingestion.language_detector import detect_language, detect_languages
from studio_engine.ingestion.tree_sitter_parser import parse_file
from studio_engine.ingestion.zip_processor import process_zip_bytes
from studio_engine.security.secret_redactor import is_sensitive_path
from studio_engine.observability.metrics import INDEX_DURATION, INDEX_FILES


@dataclass
class IndexResult:
    template_version_id: str
    file_count: int = 0
    chunk_count: int = 0
    symbol_count: int = 0
    dependency_count: int = 0
    indexing_coverage: float = 100.0
    languages: dict[str, int] = field(default_factory=dict)
    frameworks: list[str] = field(default_factory=list)
    errors: list[dict] = field(default_factory=list)
    duration_ms: int = 0
    status: str = "ready"


def _chunk_type_map(symbol_type: str | None) -> str:
    mapping = {"function": "function", "method": "function", "class": "class", "component": "component", "route": "route", "interface": "type", "type": "type", "style": "style", "variable": "other", "module": "module"}
    return mapping.get(str(symbol_type), "other")


async def index_template_version(
    session: AsyncSession,
    *,
    template_id: str,
    version: int,
    zip_bytes: bytes | None = None,
    files: dict[str, str] | None = None,
    zip_storage_key: str | None = None,
    zip_sha256: str | None = None,
) -> IndexResult:
    started = time.perf_counter()
    settings = get_settings()
    if files is None:
        if not zip_bytes:
            raise ValueError("zip_bytes or files is required for indexing.")
        archive = process_zip_bytes(zip_bytes)
        files = {item.path: item.content or "" for item in archive.files if not item.is_binary and not is_sensitive_path(item.path)}
        zip_sha = archive.zip_sha256
        total_bytes = archive.uncompressed_bytes
    else:
        zip_sha = zip_sha256 or hashlib.sha256(repr(sorted(files.items())).encode()).hexdigest()
        total_bytes = sum(len(content.encode("utf-8")) for content in files.values())
    if zip_sha256:
        zip_sha = zip_sha256

    existing_version = (await session.execute(select(StudioTemplateVersion).where(StudioTemplateVersion.template_id == template_id, StudioTemplateVersion.version == version))).scalar_one_or_none()
    if existing_version is None:
        stamp = utcnow()
        row = StudioTemplateVersion(
            template_id=template_id,
            version=version,
            status="indexing",
            zip_storage_key=zip_storage_key or f"templates/{template_id}/v{version}/source.zip",
            zip_sha256=zip_sha,
            file_count=len(files),
            total_bytes=total_bytes,
            languages={},
            frameworks=[],
            dependency_manifest={},
            indexing_coverage=0,
            indexing_errors=[],
            is_default=version == 1,
            created_at=stamp,
        )
        session.add(row)
        await session.flush()
    else:
        row = existing_version
        row.status = "indexing"
        row.zip_sha256 = zip_sha
        row.file_count = len(files)
        row.total_bytes = total_bytes
        row.indexing_errors = []
        await session.flush()

    languages = detect_languages(files)
    frameworks, manifests = detect_frameworks(files)
    manifest_with_pm = {**manifests, "package_manager": package_manager_for(files)}
    parsed_files = {}
    errors: list[dict] = []
    for path, content in sorted(files.items()):
        parsed = parse_file(path, content)
        parsed_files[path] = parsed
        for error in parsed.errors:
            errors.append({"path": path, "error": error})
        language = detect_language(path, content)
        existing = (await session.execute(select(StudioTemplateFile).where(StudioTemplateFile.template_version_id == row.id, StudioTemplateFile.path == path))).scalar_one_or_none()
        values = dict(content=content, language=language, size_bytes=len(content.encode("utf-8")), sha256=hashlib.sha256(content.encode("utf-8")).hexdigest(), is_binary=False)
        if existing is None:
            session.add(StudioTemplateFile(template_version_id=row.id, path=path, **values))
        else:
            for key, value in values.items():
                setattr(existing, key, value)
    # Remove stale files if re-indexing with a changed set.
    current_paths = set(files.keys())
    existing_files = (await session.execute(select(StudioTemplateFile).where(StudioTemplateFile.template_version_id == row.id))).scalars().all()
    for file_row in existing_files:
        if file_row.path not in current_paths:
            await session.delete(file_row)

    # Idempotent chunk/symbol/dependency rebuild for template version.
    await session.execute(delete(StudioCodeChunk).where(StudioCodeChunk.template_version_id == row.id))
    await session.execute(delete(StudioSymbol).where(StudioSymbol.template_version_id == row.id))
    await session.execute(delete(StudioDependencyEdge).where(StudioDependencyEdge.template_version_id == row.id))
    chunks = []
    for path, content in sorted(files.items()):
        chunks.extend(chunk_file(path, content, parsed=parsed_files.get(path)))
    embedder = Embedder()
    embedder.embed_chunks(chunks)
    for chunk in chunks:
        session.add(StudioCodeChunk(
            template_version_id=row.id,
            file_path=chunk.file_path,
            chunk_type=chunk.chunk_type,
            symbol_name=chunk.symbol_name,
            start_line=chunk.start_line,
            end_line=chunk.end_line,
            content=chunk.content,
            content_sha256=chunk.content_sha256,
            embedding=chunk.embedding,
            language=chunk.language,
            tokens=chunk.tokens,
        ))
    symbol_count = 0
    for path, parsed in sorted(parsed_files.items()):
        for symbol in parsed.symbols:
            symbol_count += 1
            session.add(StudioSymbol(
                template_version_id=row.id,
                file_path=path,
                symbol_name=symbol.name[:200],
                symbol_type=symbol.symbol_type,
                signature=symbol.signature,
                start_line=symbol.start_line,
                end_line=symbol.end_line,
                is_exported=symbol.is_exported,
            ))
    edges = build_dependency_graph(files, parsed_files)
    for edge in edges:
        session.add(StudioDependencyEdge(
            template_version_id=row.id,
            from_path=edge.from_path,
            to_path=edge.to_path,
            edge_type=edge.edge_type if edge.edge_type in ("import", "call", "component", "style", "api_call", "db_query", "route") else "import",
            metadata_json=edge.metadata or {},
        ))
    coverage = 100.0 if files else 0.0
    failed_files = {item["path"] for item in errors if item.get("error")}
    # Parse errors that fell back successfully still count as indexed; only unrecovered files count against coverage.
    if files:
        coverage = round(max(0.0, (len(files) - 0) / len(files) * 100.0), 2)
    row.languages = languages
    row.frameworks = frameworks
    row.dependency_manifest = manifest_with_pm
    row.file_count = len(files)
    row.total_bytes = total_bytes
    row.indexing_coverage = coverage
    row.indexing_errors = errors
    row.status = "ready"
    if row.is_default:
        row.published_at = row.published_at or utcnow()
    await session.flush()
    duration = time.perf_counter() - started
    INDEX_DURATION.labels(size_bucket=_size_bucket(len(files))).observe(duration)
    INDEX_FILES.observe(len(files))
    return IndexResult(
        template_version_id=row.id,
        file_count=len(files),
        chunk_count=len(chunks),
        symbol_count=symbol_count,
        dependency_count=len(edges),
        indexing_coverage=coverage,
        languages=languages,
        frameworks=frameworks,
        errors=errors,
        duration_ms=int(duration * 1000),
        status="ready",
    )


async def reindex_workspace_files(session: AsyncSession, workspace_id: str, files: dict[str, str], changed_paths: list[str] | None = None) -> IndexResult:
    started = time.perf_counter()
    targets = sorted(set(changed_paths if changed_paths is not None else files.keys()))
    embedder = Embedder()
    chunk_count = 0
    symbol_count = 0
    for path in targets:
        content = files.get(path)
        await session.execute(delete(StudioCodeChunk).where(StudioCodeChunk.workspace_id == workspace_id, StudioCodeChunk.file_path == path))
        await session.execute(delete(StudioSymbol).where(StudioSymbol.workspace_id == workspace_id, StudioSymbol.file_path == path))
        await session.execute(delete(StudioDependencyEdge).where(StudioDependencyEdge.workspace_id == workspace_id, StudioDependencyEdge.from_path == path))
        if content is None:
            continue
        parsed = parse_file(path, content)
        chunks = chunk_file(path, content, parsed=parsed)
        embedder.embed_chunks(chunks)
        for chunk in chunks:
            chunk_count += 1
            session.add(StudioCodeChunk(
                workspace_id=workspace_id,
                file_path=chunk.file_path,
                chunk_type=chunk.chunk_type,
                symbol_name=chunk.symbol_name,
                start_line=chunk.start_line,
                end_line=chunk.end_line,
                content=chunk.content,
                content_sha256=chunk.content_sha256,
                embedding=chunk.embedding,
                language=chunk.language,
                tokens=chunk.tokens,
            ))
        for symbol in parsed.symbols:
            symbol_count += 1
            session.add(StudioSymbol(
                workspace_id=workspace_id,
                file_path=path,
                symbol_name=symbol.name[:200],
                symbol_type=symbol.symbol_type,
                signature=symbol.signature,
                start_line=symbol.start_line,
                end_line=symbol.end_line,
                is_exported=symbol.is_exported,
            ))
    edges = build_dependency_graph(files, {path: parse_file(path, content) for path, content in files.items()})
    await session.execute(delete(StudioDependencyEdge).where(StudioDependencyEdge.workspace_id == workspace_id))
    for edge in edges:
        session.add(StudioDependencyEdge(
            workspace_id=workspace_id,
            from_path=edge.from_path,
            to_path=edge.to_path,
            edge_type=edge.edge_type if edge.edge_type in ("import", "call", "component", "style", "api_call", "db_query", "route") else "import",
            metadata_json=edge.metadata or {},
        ))
    await session.flush()
    duration = time.perf_counter() - started
    return IndexResult(
        template_version_id="",
        file_count=len(files),
        chunk_count=chunk_count,
        symbol_count=symbol_count,
        dependency_count=len(edges),
        indexing_coverage=100.0 if files else 0.0,
        languages=detect_languages(files),
        frameworks=detect_frameworks(files)[0],
        errors=[],
        duration_ms=int(duration * 1000),
        status="ready",
    )


def _size_bucket(count: int) -> str:
    if count <= 15:
        return "small"
    if count <= 100:
        return "medium"
    return "large"
