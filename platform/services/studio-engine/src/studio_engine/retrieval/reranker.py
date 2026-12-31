from studio_engine.retrieval.dense_search import tokenize
from studio_engine.retrieval.types import RetrievalCandidate

_CROSS_ENCODER = None
_CROSS_ENCODER_CHECKED = False


def _try_cross_encoder(query: str, texts: list[str]) -> list[float] | None:
    global _CROSS_ENCODER, _CROSS_ENCODER_CHECKED
    if not _CROSS_ENCODER_CHECKED:
        _CROSS_ENCODER_CHECKED = True
        try:
            from sentence_transformers import CrossEncoder  # type: ignore
            _CROSS_ENCODER = CrossEncoder("cross-encoder/ms-marco-MiniLM-L-6-v2")
        except Exception:
            _CROSS_ENCODER = None
    if _CROSS_ENCODER is None:
        return None
    try:
        scores = _CROSS_ENCODER.predict([(query, text) for text in texts])
        return [float(score) for score in scores]
    except Exception:
        return None


def rerank(query: str, candidates: list[RetrievalCandidate], *, top_k: int = 15) -> list[RetrievalCandidate]:
    if not candidates:
        return []
    query_terms = set(tokenize(query))
    phrase = query.lower().strip()
    cross_scores = _try_cross_encoder(query, [candidate.content[:1500] for candidate in candidates[:30]])
    reranked: list[RetrievalCandidate] = []
    for index, candidate in enumerate(candidates[:30]):
        content_terms = set(tokenize(candidate.content[:6000]))
        overlap = len(query_terms & content_terms) / max(1, len(query_terms)) if query_terms else 0.0
        symbol_bonus = 0.25 if candidate.symbol_name and any(term in candidate.symbol_name.lower() for term in query_terms) else 0.0
        phrase_bonus = 0.2 if phrase and phrase in candidate.content.lower() else 0.0
        path_bonus = 0.1 if any(term in candidate.file_path.lower() for term in query_terms if len(term) >= 4) else 0.0
        base = candidate.score * 0.25 + overlap * 0.45 + symbol_bonus + phrase_bonus + path_bonus
        if cross_scores is not None and index < len(cross_scores):
            base += max(0.0, cross_scores[index]) * 0.1
        reranked.append(RetrievalCandidate(**{**candidate.__dict__, "score": round(float(base), 6), "strategy": f"{candidate.strategy}+rerank"}))
    reranked.sort(key=lambda item: item.score, reverse=True)
    return reranked[:top_k]
