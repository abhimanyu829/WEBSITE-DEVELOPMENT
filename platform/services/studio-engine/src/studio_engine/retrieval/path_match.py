from __future__ import annotations

from studio_engine.retrieval.dense_search import tokenize
from studio_engine.retrieval.types import RetrievalCandidate


def path_match(query: str, candidates: list[RetrievalCandidate], *, top_k: int = 10) -> list[RetrievalCandidate]:
    query_terms = set(tokenize(query))
    query_lower = query.lower()
    path_aliases = {
        "header": ["header", "navbar", "nav", "topbar"],
        "footer": ["footer"],
        "hero": ["hero", "banner"],
        "about": ["about"],
        "login": ["login", "signin", "auth"],
        "dashboard": ["dashboard"],
        "button": ["button", "btn"],
        "background": ["css", "theme", "styles", "globals"],
        "color": ["css", "theme", "styles", "globals"],
        "route": ["route", "api", "page"],
        "api": ["route", "api"],
        "test": ["test", "spec"],
        "component": ["component", "components"],
    }
    expanded = set(query_terms)
    for key, aliases in path_aliases.items():
        if key in query_lower or key in query_terms:
            expanded.update(aliases)
    scored: list[RetrievalCandidate] = []
    for candidate in candidates:
        path = candidate.file_path.lower()
        path_terms = set(tokenize(path.replace("/", " ").replace(".", " ").replace("-", " ")))
        overlap = len(expanded & path_terms)
        direct = 1.0 if any(term and term in path for term in query_terms if len(term) >= 3) else 0.0
        if overlap <= 0 and direct <= 0:
            continue
        score = direct * 0.7 + min(0.5, overlap * 0.18)
        scored.append(RetrievalCandidate(**{**candidate.__dict__, "score": score, "strategy": "path"}))
    scored.sort(key=lambda item: item.score, reverse=True)
    return scored[:top_k]
