from __future__ import annotations

import math
import re
from collections import Counter

from studio_engine.ingestion.embedder import Embedder, cosine_similarity
from studio_engine.retrieval.types import RetrievalCandidate

_TOKEN_RE = re.compile(r"[A-Za-z0-9_]+")


def tokenize(text: str) -> list[str]:
    return [token.lower() for token in _TOKEN_RE.findall(str(text or "")) if len(token) > 1 or token.isdigit()]


def dense_search(query: str, candidates: list[RetrievalCandidate], *, top_k: int = 50, embedder: Embedder | None = None) -> list[RetrievalCandidate]:
    embedder = embedder or Embedder()
    query_vector = embedder.embed_text(query)
    missing = [c for c in candidates if not c.embedding]
    if missing:
        vectors = embedder.embed_texts([c.content[:4000] for c in missing])
        vector_map = {c.chunk_id: vec for c, vec in zip(missing, vectors)}
        for candidate, vector in zip(missing, vectors):
            candidate.embedding = vector
    else:
        vector_map = {}
    scored: list[RetrievalCandidate] = []
    for candidate in candidates:
        vector = candidate.embedding or vector_map.get(candidate.chunk_id)
        score = cosine_similarity(query_vector, vector)
        if score <= 0:
            continue
        scored.append(RetrievalCandidate(**{**candidate.__dict__, "score": float(score), "strategy": "dense"}))
    scored.sort(key=lambda item: item.score, reverse=True)
    return scored[:top_k]


def bm25_search(query: str, candidates: list[RetrievalCandidate], *, top_k: int = 30, k1: float = 1.5, b: float = 0.75) -> list[RetrievalCandidate]:
    query_terms = tokenize(query)
    if not query_terms:
        return []
    documents = [tokenize(candidate.content) for candidate in candidates]
    if not documents:
        return []
    avg_len = sum(len(doc) for doc in documents) / max(1, len(documents)) or 1.0
    doc_freq: Counter[str] = Counter()
    for doc in documents:
        for term in set(doc):
            doc_freq[term] += 1
    scored: list[RetrievalCandidate] = []
    total_docs = len(documents)
    for candidate, doc in zip(candidates, documents):
        if not doc:
            continue
        counts = Counter(doc)
        length = len(doc)
        score = 0.0
        for term in query_terms:
            if term not in counts:
                continue
            idf = math.log(1 + (total_docs - doc_freq[term] + 0.5) / (doc_freq[term] + 0.5))
            freq = counts[term]
            score += idf * (freq * (k1 + 1)) / (freq + k1 * (1 - b + b * length / avg_len))
        if score > 0:
            scored.append(RetrievalCandidate(**{**candidate.__dict__, "score": score, "strategy": "bm25"}))
    scored.sort(key=lambda item: item.score, reverse=True)
    return scored[:top_k]


def symbol_query_identifiers(query: str) -> list[str]:
    tokens = re.findall(r"[A-Za-z_$][A-Za-z0-9_$-]*", query or "")
    identifiers: set[str] = set()
    for token in tokens:
        if len(token) < 3:
            continue
        if re.search(r"[A-Z]", token[1:]):
            identifiers.update(part.lower() for part in re.split(r"(?=[A-Z])", token) if len(part) >= 2)
        identifiers.add(token.lower())
        if "_" in token:
            identifiers.update(part.lower() for part in token.split("_") if len(part) >= 2)
    stop = {"the", "and", "for", "with", "change", "make", "add", "fix", "page", "section", "component", "color", "background", "into", "this"}
    return sorted(identifier for identifier in identifiers if identifier not in stop)


def symbol_lookup(query: str, symbols: list[dict], candidates: list[RetrievalCandidate], *, top_k: int = 20) -> list[RetrievalCandidate]:
    identifiers = symbol_query_identifiers(query)
    if not identifiers:
        return []
    matched: list[tuple[float, dict]] = []
    lowered_query = query.lower()
    for symbol in symbols:
        name = str(symbol.get("symbol_name") or symbol.get("name") or "")
        if not name:
            continue
        lname = name.lower()
        score = 0.0
        if lname in lowered_query:
            score = 1.0
        elif any(identifier == lname or identifier in lname or lname in identifier for identifier in identifiers):
            score = 0.7
        elif any(identifier in "".join(part.lower() for part in lname.split(".")) for identifier in identifiers):
            score = 0.5
        if score > 0:
            matched.append((score, symbol))
    matched.sort(key=lambda item: item[0], reverse=True)
    selected: dict[str, RetrievalCandidate] = {}
    for score, symbol in matched[:top_k]:
        file_path = str(symbol.get("file_path") or symbol.get("path") or "")
        start_line = int(symbol.get("start_line") or symbol.get("line") or 1)
        end_line = int(symbol.get("end_line") or start_line)
        for candidate in candidates:
            if candidate.file_path == file_path and candidate.start_line <= end_line and candidate.end_line >= start_line:
                selected.setdefault(candidate.chunk_id, RetrievalCandidate(**{**candidate.__dict__, "score": score, "strategy": "symbol"}))
                break
    return sorted(selected.values(), key=lambda item: item.score, reverse=True)[:top_k]
