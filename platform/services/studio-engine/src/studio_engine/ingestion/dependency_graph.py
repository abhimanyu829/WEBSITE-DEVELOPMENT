from __future__ import annotations

import posixpath
from pathlib import PurePosixPath

from studio_engine.ingestion.tree_sitter_parser import ParsedFile, ParsedDependency, parse_file

_EXTENSIONS = ("", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".html", ".py")


def _resolve_import(from_path: str, specifier: str, all_paths: set[str]) -> tuple[str | None, str]:
    if not specifier or specifier.startswith(("@", "http://", "https://", "data:", "node:")):
        if specifier.startswith("@/"):
            candidate_root = specifier[2:]
            for ext in _EXTENSIONS:
                candidate = candidate_root + ext
                if candidate in all_paths:
                    return candidate, "import"
            for prefix in ("src/", "app/", ""):
                for ext in _EXTENSIONS:
                    candidate = prefix + candidate_root + ext
                    if candidate in all_paths:
                        return candidate, "import"
        return None, "import"
    if specifier.startswith("#"):
        return None, "import"
    base_dir = str(PurePosixPath(from_path).parent)
    if base_dir == ".":
        base_dir = ""
    if specifier.startswith("/"):
        joined = specifier.lstrip("/")
    else:
        joined = posixpath.normpath(posixpath.join(base_dir, specifier) if base_dir else specifier)
    if joined.startswith(".."):
        return None, "import"
    candidates = [joined]
    if specifier.endswith(".js") or specifier.endswith(".mjs") or specifier.endswith(".cjs"):
        stem = joined.rsplit(".", 1)[0]
        candidates.extend([stem + ".ts", stem + ".tsx", stem + ".jsx", stem + ".js"])
    for ext in _EXTENSIONS:
        candidates.append(joined + ext)
    candidates.extend([f"{joined}/index.ts", f"{joined}/index.tsx", f"{joined}/index.js", f"{joined}/index.jsx"])
    for candidate in candidates:
        if candidate in all_paths:
            edge_type = "style" if candidate.endswith((".css", ".scss", ".sass", ".less")) else "import"
            return candidate, edge_type
    return None, "import"


def build_dependency_graph(files: dict[str, str], parsed_files: dict[str, ParsedFile] | None = None) -> list[ParsedDependency]:
    all_paths = set(files.keys())
    edges: dict[tuple[str, str, str], ParsedDependency] = {}
    parsed_map = parsed_files or {}
    for path, content in files.items():
        parsed = parsed_map.get(path) or parse_file(path, content)
        for specifier in parsed.imports:
            target, edge_type = _resolve_import(path, specifier, all_paths)
            if target and target != path:
                key = (path, target, edge_type)
                edges[key] = ParsedDependency(from_path=path, to_path=target, edge_type=edge_type, metadata={"specifier": specifier[:200]})
            elif specifier and not specifier.startswith(("http", "react", "next", "node:", "@")):
                if target is None and ("/" in specifier or specifier.startswith(".")):
                    key = (path, specifier[:200], "unresolved")
                    edges.setdefault(key, ParsedDependency(from_path=path, to_path=specifier[:200], edge_type="import", metadata={"unresolved": True}))
        if path.endswith((".html", ".htm")):
            import re
            for match in re.finditer(r"<script[^>]+src=[\"']([^\"']+)[\"']", content):
                target, _ = _resolve_import(path, match.group(1), all_paths)
                if target:
                    edges[(path, target, "component")] = ParsedDependency(from_path=path, to_path=target, edge_type="component")
            for match in re.finditer(r"<link[^>]+href=[\"']([^\"']+\.css[^\"']*)[\"']", content):
                target, _ = _resolve_import(path, match.group(1), all_paths)
                if target:
                    edges[(path, target, "style")] = ParsedDependency(from_path=path, to_path=target, edge_type="style")
        if path.endswith((".ts", ".tsx")):
            import re
            if re.search(r"\bfetch\s*\(\s*['\"]/api/", content):
                edges[(path, "/api", "api_call")] = ParsedDependency(from_path=path, to_path="/api", edge_type="api_call", metadata={"kind": "client-fetch"})
            if "prisma." in content or "drizzle" in content:
                edges[(path, "database", "db_query")] = ParsedDependency(from_path=path, to_path="database", edge_type="db_query")
    return sorted(edges.values(), key=lambda edge: (edge.from_path, edge.to_path, edge.edge_type))


def graph_to_networkx(edges: list[ParsedDependency]):
    try:
        import networkx as nx
    except Exception:
        return None
    graph = nx.DiGraph()
    for edge in edges:
        graph.add_edge(edge.from_path, edge.to_path, edge_type=edge.edge_type)
    return graph


def neighbors(edges: list[ParsedDependency], paths: list[str], hops: int = 2) -> list[dict]:
    graph = graph_to_networkx(edges)
    if graph is None:
        return []
    seeds = [path for path in paths if path in graph]
    result: list[dict] = []
    seen: set[str] = set()
    frontier = [(path, 0) for path in seeds]
    while frontier:
        node, distance = frontier.pop(0)
        if node in seen or distance > hops:
            continue
        seen.add(node)
        if distance > 0:
            result.append({"path": node, "hop": distance, "score": 0.5 ** distance})
        if distance < hops:
            for neighbor in list(graph.successors(node)) + list(graph.predecessors(node)):
                if neighbor not in seen:
                    frontier.append((neighbor, distance + 1))
    return result
