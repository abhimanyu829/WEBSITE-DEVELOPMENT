"""Hybrid retrieval based on dense embeddings + BM25 + symbol lookup + dependency graph traversal + path matching."""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class RetrievalCandidate:
    chunk_id: str
    file_path: str
    content: str
    score: float = 0.0
    strategy: str = "hybrid"
    symbol_name: str | None = None
    chunk_type: str = "other"
    tokens: int = 0
    embedding: list[float] | None = None
    start_line: int = 1
    end_line: int = 1

    def to_dict(self, include_content: bool = True) -> dict:
        data = {
            "chunk_id": self.chunk_id,
            "file_path": self.file_path,
            "score": round(self.score, 6),
            "strategy": self.strategy,
            "symbol_name": self.symbol_name,
            "chunk_type": self.chunk_type,
            "tokens": self.tokens,
            "start_line": self.start_line,
            "end_line": self.end_line,
        }
        if include_content:
            data["content"] = self.content
        return data


@dataclass
class ContextBundle:
    files: list[dict] = field(default_factory=list)
    symbols: list[dict] = field(default_factory=list)
    dependencies: list[dict] = field(default_factory=list)
    chunks: list[RetrievalCandidate] = field(default_factory=list)
    total_tokens: int = 0
    retrieval_metadata: dict = field(default_factory=dict)

    def to_dict(self, include_content: bool = True) -> dict:
        return {
            "files": self.files,
            "symbols": self.symbols,
            "dependencies": self.dependencies,
            "chunks": [chunk.to_dict(include_content=include_content) for chunk in self.chunks],
            "total_tokens": self.total_tokens,
            "retrieval_metadata": self.retrieval_metadata,
        }
