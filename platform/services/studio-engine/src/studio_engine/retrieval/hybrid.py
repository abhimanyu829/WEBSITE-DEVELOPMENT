from __future__ import annotations

import time

from studio_engine.ingestion.chunker import chunk_file, token_count
from studio_engine.ingestion.dependency_graph import build_dependency_graph
from studio_engine.ingestion.embedder import Embedder
from studio_engine.ingestion.tree_sitter_parser import parse_file
from studio_engine.observability.metrics import RETRIEVAL_DURATION, RETRIEVAL_RESULTS
from studio_engine.retrieval.dense_search import bm25_search, dense_search, symbol_lookup
from studio_engine.retrieval.graph_traversal import graph_traversal
from studio_engine.retrieval.path_match import path_match
from studio_engine.retrieval.reranker import rerank
from studio_engine.retrieval.types import ContextBundle, RetrievalCandidate


def rrf_fuse(strategies: dict[str, list[RetrievalCandidate]], *, k: int = 60) -> list[RetrievalCandidate]:
    scores: dict[str, float] = {}
    representatives: dict[str, RetrievalCandidate] = {}
    strategies_by_chunk: dict[str, list[str]] = {}
    for strategy, items in strategies.items():
        for rank, item in enumerate(items, start=1):
            scores[item.chunk_id] = scores.get(item.chunk_id, 0.0) + 1.0 / (k + rank)
            representatives.setdefault(item.chunk_id, item)
            strategies_by_chunk.setdefault(item.chunk_id, []).append(strategy)
    if not scores:
        return []
    maximum = max(scores.values()) or 1.0
    fused: list[RetrievalCandidate] = []
    for chunk_id, score in scores.items():
        representative = representatives[chunk_id]
        fused.append(RetrievalCandidate(**{**representative.__dict__, "score": round(score / maximum, 6), "strategy": "+".join(strategies_by_chunk.get(chunk_id, []))}))
    fused.sort(key=lambda item: item.score, reverse=True)
    return fused


def hybrid_retrieve(
    query: str,
    candidates: list[RetrievalCandidate],
    *,
    symbols: list[dict] | None = None,
    edges: list[dict] | None = None,
    top_k: int = 15,
    context_budget_tokens: int = 32000,
    embedder: Embedder | None = None,
    query_variants: list[str] | None = None,
) -> ContextBundle:
    started = time.perf_counter()
    symbols = symbols or []
    edges = edges or []
    embedder = embedder or Embedder()
    strategies: dict[str, list[RetrievalCandidate]] = {}
    with_scope = "hybrid"
    try:
        dense = dense_search(query, candidates, top_k=50, embedder=embedder)
        strategies["dense"] = dense
        RETRIEVAL_DURATION.labels(strategy="dense").observe(time.perf_counter() - started)
        strategies["bm25"] = bm25_search(query, candidates, top_k=30)
        RETRIEVAL_DURATION.labels(strategy="bm25").observe(time.perf_counter() - started)
        strategies["symbol"] = symbol_lookup(query, symbols, candidates, top_k=20)
        seed_paths = list(dict.fromkeys([item.file_path for key in ("dense", "bm25", "symbol") for item in strategies.get(key, [])[:8]]))
        strategies["graph"] = graph_traversal(seed_paths, edges, candidates, top_k=20)
        strategies["path"] = path_match(query, candidates, top_k=10)
        if query_variants:
            variant_hits = []
            for variant in query_variants[:3]:
                variant_hits.extend(dense_search(variant, candidates, top_k=15, embedder=embedder))
            strategies["query_expansion"] = variant_hits
    except Exception:
        # Deterministic lexical fallback keeps retrieval available if an embedding backend fails.
        strategies = {"bm25": bm25_search(query, candidates, top_k=50), "path": path_match(query, candidates, top_k=15)}
        with_scope = "fallback"

    present = {name: items for name, items in strategies.items() if items}
    fused = rrf_fuse(present)
    reranked = rerank(query, fused, top_k=top_k)
    if not reranked and candidates:
        query_terms = set(query.lower().split())
        scored = []
        for candidate in candidates:
            content = candidate.content.lower()
            score = sum(1 for term in query_terms if term.strip("?.,!") and term.strip("?.,!") in content)
            scored.append(RetrievalCandidate(**{**candidate.__dict__, "score": float(score), "strategy": "lexical_fallback"}))
        reranked = sorted(scored, key=lambda item: item.score, reverse=True)[:top_k]

    selected: list[RetrievalCandidate] = []
    used_tokens = 0
    budget = max(1000, context_budget_tokens - 5000)
    for candidate in reranked:
        cost = candidate.tokens or token_count(candidate.content)
        if selected and used_tokens + cost > budget:
            continue
        candidate_tokens = cost
        selected.append(candidate)
        used_tokens += candidate_tokens

    # Prefer whole small files over chunks when they fit.
    file_map: dict[str, dict] = {}
    for chunk in selected:
        entry = file_map.setdefault(chunk.file_path, {"path": chunk.file_path, "matched_chunks": 0, "symbols": [], "content_or_outline": None, "score": chunk.score})
        entry["matched_chunks"] += 1
        entry["score"] = max(entry["score"], chunk.score)
        if chunk.symbol_name and chunk.symbol_name not in entry["symbols"]:
            entry["symbols"].append(chunk.symbol_name)
        if entry["content_or_outline"] is None:
            entry["content_or_outline"] = chunk.content if chunk.tokens <= 8000 else f"{chunk.symbol_name or chunk.file_path} ({chunk.start_line}-{chunk.end_line})"
    files = sorted(file_map.values(), key=lambda item: item["score"], reverse=True)
    selected_symbols = [
        {"name": symbol.get("symbol_name") or symbol.get("name"), "path": symbol.get("file_path") or symbol.get("path"), "line": symbol.get("start_line") or symbol.get("line"), "signature": symbol.get("signature")}
        for symbol in symbols
        if any((symbol.get("symbol_name") or symbol.get("name")) and str(symbol.get("symbol_name") or symbol.get("name")).lower() in query.lower() for _ in [0])
    ][:20]
    dependencies = [edge for edge in edges if edge.get("from_path") in file_map][:40]
    RETRIEVAL_DURATION.labels(strategy="total").observe(time.perf_counter() - started)
    RETRIEVAL_RESULTS.observe(len(selected))
    return ContextBundle(
        files=files,
        symbols=selected_symbols,
        dependencies=dependencies,
        chunks=selected,
        total_tokens=used_tokens,
        retrieval_metadata={
            "query": query[:500],
            "strategies_used": sorted(present.keys()),
            "scope": with_scope,
            "candidate_count": len(candidates),
            "latency_ms": int((time.perf_counter() - started) * 1000),
            "budget_tokens": context_budget_tokens,
        },
    )


def build_retrieval_artifacts(files: dict[str, str]) -> tuple[list[RetrievalCandidate], list[dict], list[dict]]:
    candidates: list[RetrievalCandidate] = []
    symbols: list[dict] = []
    parsed_map = {}
    for path, content in sorted(files.items()):
        parsed = parse_file(path, content)
        parsed_map[path] = parsed
        for chunk in chunk_file(path, content, parsed=parsed):
            candidates.append(RetrievalCandidate(
                chunk_id=f"{path}:{chunk.start_line}:{chunk.chunk_type}:{chunk.symbol_name or ''}",
                file_path=path,
                content=chunk.content,
                symbol_name=chunk.symbol_name,
                chunk_type=chunk.chunk_type,
                tokens=chunk.tokens,
                start_line=chunk.start_line,
                end_line=chunk.end_line,
            ))
        for symbol in parsed.symbols:
            symbols.append({
                "symbol_name": symbol.name, "symbol_type": symbol.symbol_type, "file_path": path,
                "start_line": symbol.start_line, "end_line": symbol.end_line, "signature": symbol.signature, "is_exported": symbol.is_exported,
            })
    edges = [{"from_path": edge.from_path, "to_path": edge.to_path, "edge_type": edge.edge_type, "metadata": edge.metadata} for edge in build_dependency_graph(files, parsed_map)]
    return candidates, symbols, edges


def retrieve_from_files(query: str, files: dict[str, str], *, top_k: int = 15, context_budget_tokens: int = 32000) -> ContextBundle:
    candidates, symbols, edges = build_retrieval_artifacts(files)
    return hybrid_retrieve(query, candidates, symbols=symbols, edges=edges, top_k=top_k, context_budget_tokens=context_budget_tokens)


class RunIndex:
    """Reuse parsed chunks and vectors within one run, never across tenants."""

    def __init__(self):
        self.snapshot = None
        self.artifacts = None

    def retrieve(self, query, files, **options):
        from studio_engine.agent.safe_apply import contains_secret, safe
        if self.snapshot != files:
            visible = {}
            for path, content in files.items():
                try:
                    safe(path)
                except ValueError:
                    continue
                if not contains_secret(content):
                    visible[path] = content
            self.artifacts = build_retrieval_artifacts(visible)
            self.snapshot = files.copy()
        candidates, symbols, edges = self.artifacts
        return hybrid_retrieve(query, candidates, symbols=symbols, edges=edges, **options)
