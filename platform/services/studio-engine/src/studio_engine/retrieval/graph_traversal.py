from studio_engine.ingestion.dependency_graph import graph_to_networkx, neighbors
from studio_engine.retrieval.types import RetrievalCandidate


def graph_traversal(seed_paths: list[str], edges: list[dict], candidates: list[RetrievalCandidate], *, top_k: int = 20, hops: int = 2) -> list[RetrievalCandidate]:
    seed_set = set(seed_paths)
    adjacency: dict[str, set[str]] = {}
    for edge in edges:
        from_path = str(edge.get("from_path") or edge.get("from") or "")
        to_path = str(edge.get("to_path") or edge.get("to") or "")
        if not from_path or not to_path:
            continue
        adjacency.setdefault(from_path, set()).add(to_path)
        adjacency.setdefault(to_path, set()).add(from_path)
    scores: dict[str, float] = {}
    frontier: list[tuple[str, int]] = [(path, 0) for path in seed_paths]
    visited: set[str] = set()
    while frontier:
        node, depth = frontier.pop(0)
        if node in visited or depth > hops:
            continue
        visited.add(node)
        if depth > 0:
            scores[node] = max(scores.get(node, 0.0), 0.5 ** depth)
        if depth < hops:
            for neighbor in adjacency.get(node, set()):
                if neighbor not in visited:
                    frontier.append((neighbor, depth + 1))
    result: list[RetrievalCandidate] = []
    for candidate in candidates:
        if candidate.file_path in scores and candidate.file_path not in seed_set:
            result.append(RetrievalCandidate(**{**candidate.__dict__, "score": scores[candidate.file_path], "strategy": "graph"}))
    result.sort(key=lambda item: item.score, reverse=True)
    return result[:top_k]
