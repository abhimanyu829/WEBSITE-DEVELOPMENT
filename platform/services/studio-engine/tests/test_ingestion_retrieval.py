import base64
import hashlib
import io
import time
import zipfile

import pytest
import pytest_asyncio
from sqlalchemy import select

from studio_engine.db.models import StudioCodeChunk, StudioDependencyEdge, StudioSymbol, StudioTemplateFile, StudioTemplateVersion
from studio_engine.db.session import dispose_db, init_db, reset_engine_cache, session_scope
from studio_engine.ingestion.chunker import chunk_file
from studio_engine.ingestion.dependency_graph import build_dependency_graph
from studio_engine.ingestion.embedder import local_hash_embedding, cosine_similarity
from studio_engine.ingestion.service import index_template_version, reindex_workspace_files
from studio_engine.ingestion.tree_sitter_parser import parse_file
from studio_engine.retrieval.hybrid import retrieve_from_files

FILES = {
    "index.html": '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sample</title><link rel="stylesheet" href="assets/css/styles.css"><script type="module" src="assets/js/main.mjs"></script></head><body><header class="site-header"><a class="brand" href="#">Sample</a><nav><button id="menu-toggle">Menu</button></nav></header><main><h1>Sample Studio</h1><p>Welcome to the sample application.</p></main><footer><p>© 2026 Sample</p></footer></body></html>',
    "assets/css/styles.css": ":root{--bg:#ffffff;--ink:#111111;--accent:#10b981}\nbody{background:var(--bg);color:var(--ink);font-family:system-ui}\n.site-header{background:#f5f5f5;padding:16px}\nbutton{background:var(--accent)}\n",
    "assets/js/main.mjs": 'export function initMenu(){ const button = document.querySelector("#menu-toggle"); button?.addEventListener("click", () => document.body.classList.toggle("menu-open")); }\ninitMenu();\n',
    "src/components/Header.tsx": 'import React from "react";\nexport function Header({ title }: { title: string }) {\n  return <header className="site-header"><h1>{title}</h1><button>Menu</button></header>;\n}\nexport default Header;\n',
    "src/components/Footer.tsx": 'import React from "react";\nexport function Footer() {\n  return <footer><p>Footer social links</p><a href="https://twitter.com">Twitter</a></footer>;\n}\n',
    "src/app/page.tsx": 'import { Header } from "../components/Header";\nimport { Footer } from "../components/Footer";\nexport default function HomePage() {\n  return <main><Header title="Sample" /><section><h1>Home page layout</h1></section><Footer /></main>;\n}\n',
    "src/app/api/health/route.ts": 'export async function GET() {\n  return Response.json({ status: "ok" });\n}\n',
    "src/lib/utils.ts": 'export function formatInrCurrency(value: number): string {\n  return "INR " + value.toLocaleString("en-IN");\n}\nexport const slugifyText = (text: string) => text.toLowerCase().replace(/\\s+/g, "-");\n',
    "src/types.ts": 'export interface UserProfile {\n  id: string;\n  name: string;\n  email: string;\n}\nexport type ThemeMode = "light" | "dark";\n',
    "package.json": '{"name":"sample-app","version":"1.0.0","scripts":{"build":"next build","dev":"next dev","test":"vitest run"},"dependencies":{"next":"15.0.0","react":"19.0.0"},"devDependencies":{"typescript":"5.9.0","vitest":"5.0.0","tailwindcss":"4.0.0"}}',
    "tsconfig.json": '{"compilerOptions":{"strict":true,"jsx":"preserve"}}',
    "tailwind.config.ts": 'export default { theme: { extend: { colors: { brand: "#667eea", accent: "#764ba2" } } } };\n',
    "README.md": "# Sample App\n\nThis project documentation describes installation, development and deployment for the sample application.\n",
    "scripts/seed.ts": 'import { formatInrCurrency } from "../src/lib/utils";\nconsole.log(formatInrCurrency(100));\n',
    "src/data/users.json": '[{"id":"1","name":"Asha"}]',
}


def make_zip(files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for path, content in files.items():
            zf.writestr(path, content)
    return buffer.getvalue()


@pytest_asyncio.fixture
async def db_session(tmp_path):
    reset_engine_cache()
    url = f"sqlite+aiosqlite:///{(tmp_path / 'ingest.db').as_posix()}"
    await init_db(url=url, create_tables=True)
    async with session_scope(url) as session:
        yield session
    await dispose_db()
    reset_engine_cache()


@pytest.mark.asyncio
async def test_template_indexing_15_files_100_percent_coverage_symbols_chunks_embeddings_and_idempotency(db_session):
    archive = make_zip(FILES)
    # Need a real template row because Postgres has FK; SQLite does not enforce FKs by default, indexer uses template_id string.
    result = await index_template_version(db_session, template_id="44444444-4444-4444-8444-000000000001", version=1, zip_bytes=archive)
    assert result.file_count == 15
    assert result.indexing_coverage == 100.0
    assert result.status == "ready"
    assert result.chunk_count > 0
    assert result.symbol_count > 0
    assert result.dependency_count > 0
    assert result.frameworks and "nextjs" in result.frameworks and "tailwind" in result.frameworks
    assert result.languages.get("typescript", 0) >= 5
    version_id = result.template_version_id

    files = (await db_session.execute(select(StudioTemplateFile).where(StudioTemplateFile.template_version_id == version_id))).scalars().all()
    chunks = (await db_session.execute(select(StudioCodeChunk).where(StudioCodeChunk.template_version_id == version_id))).scalars().all()
    symbols = (await db_session.execute(select(StudioSymbol).where(StudioSymbol.template_version_id == version_id))).scalars().all()
    edges = (await db_session.execute(select(StudioDependencyEdge).where(StudioDependencyEdge.template_version_id == version_id))).scalars().all()
    assert len(files) == 15
    assert len(chunks) >= 15
    assert all(chunk.embedding and len(chunk.embedding) == 1536 for chunk in chunks)
    assert all(chunk.content_sha256 and len(chunk.content_sha256) == 64 for chunk in chunks)
    assert any(symbol.symbol_name in ("Header", "Footer", "HomePage") for symbol in symbols)
    assert any(symbol.symbol_name == "formatInrCurrency" for symbol in symbols)
    assert any(edge.from_path == "index.html" and edge.to_path == "assets/css/styles.css" for edge in edges)
    assert any(edge.from_path == "src/app/page.tsx" and edge.to_path == "src/components/Header.tsx" for edge in edges)

    # Idempotent re-index does not duplicate rows.
    again = await index_template_version(db_session, template_id="44444444-4444-4444-8444-000000000001", version=1, zip_bytes=archive)
    chunks_after = (await db_session.execute(select(StudioCodeChunk).where(StudioCodeChunk.template_version_id == again.template_version_id))).scalars().all()
    files_after = (await db_session.execute(select(StudioTemplateFile).where(StudioTemplateFile.template_version_id == again.template_version_id))).scalars().all()
    assert len(chunks_after) == len(chunks)
    assert len(files_after) == 15


def test_tree_sitter_symbols_dependencies_and_chunking():
    ts = parse_file("src/components/Header.tsx", FILES["src/components/Header.tsx"])
    assert any(symbol.name == "Header" for symbol in ts.symbols)
    assert ts.parser_used in ("tree_sitter", "regex", "python_ast")
    py = parse_file("service.py", "import os\n\nclass Worker:\n    def run(self, value):\n        return value + 1\n\ndef helper(x):\n    return x * 2\n")
    assert any(s.name == "Worker" and s.symbol_type == "class" for s in py.symbols)
    assert any(s.name == "helper" and s.symbol_type == "function" for s in py.symbols)
    assert "os" in py.imports
    chunks = chunk_file("src/lib/utils.ts", FILES["src/lib/utils.ts"])
    assert chunks and any(chunk.symbol_name == "formatInrCurrency" for chunk in chunks)
    edges = build_dependency_graph(FILES)
    assert any(edge.from_path == "src/app/page.tsx" and edge.to_path == "src/components/Header.tsx" for edge in edges)
    assert any(edge.from_path == "scripts/seed.ts" and edge.to_path == "src/lib/utils.ts" for edge in edges)


def test_hybrid_retrieval_precision_at_5_on_10_queries():
    queries = [
        ("change the header background color", {"src/components/Header.tsx", "assets/css/styles.css"}),
        ("add API health route", {"src/app/api/health/route.ts"}),
        ("format currency utility", {"src/lib/utils.ts"}),
        ("TypeScript user profile interface type", {"src/types.ts"}),
        ("footer component social links", {"src/components/Footer.tsx"}),
        ("home page layout component", {"src/app/page.tsx"}),
        ("seed database script", {"scripts/seed.ts"}),
        ("package manifest build scripts dependencies", {"package.json"}),
        ("tailwind theme brand accent colors", {"tailwind.config.ts"}),
        ("project documentation installation deployment", {"README.md"}),
    ]
    hits = 0
    started = time.perf_counter()
    for query, expected_any in queries:
        bundle = retrieve_from_files(query, FILES, top_k=5)
        top_files = [item["path"] for item in bundle.files[:5]]
        if any(path in top_files for path in expected_any):
            hits += 1
    precision = hits / len(queries)
    elapsed = time.perf_counter() - started
    assert precision >= 0.7, f"precision@5={precision}"
    assert elapsed / len(queries) < 0.8
    # Embeddings deterministic and normalised enough for cosine search.
    vec = local_hash_embedding("header background color")
    assert len(vec) == 1536 and 0.99 <= cosine_similarity(vec, vec) <= 1.001


def test_embedding_large_project_batching_and_retrieval_budget():
    vec = local_hash_embedding("x " * 5000)
    assert len(vec) == 1536
    big_files = {f"src/components/Comp{i}.tsx": f"export function Comp{i}() {{ return <div>Component {i}</div>; }}\n" for i in range(40)}
    bundle = retrieve_from_files("Component 12", big_files, top_k=10, context_budget_tokens=8000)
    assert bundle.total_tokens <= 8000
    assert any(item["path"] == "src/components/Comp12.tsx" for item in bundle.files[:5])
