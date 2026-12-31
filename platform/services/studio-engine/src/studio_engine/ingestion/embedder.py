from __future__ import annotations

import hashlib
import math
import os
import re
from dataclasses import dataclass

from studio_engine.config import get_settings
from studio_engine.ingestion.chunker import CodeChunk

_TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+")


def local_hash_embedding(text: str, dimensions: int | None = None) -> list[float]:
    dims = dimensions or get_settings().embedding_dimensions
    vector = [0.0] * dims
    tokens = _TOKEN_RE.findall(str(text or "").lower())
    if not tokens:
        vector[0] = 1.0
        return vector
    for index, token in enumerate(tokens):
        digest = hashlib.sha256(token.encode("utf-8")).digest()
        slot = int.from_bytes(digest[:4], "big") % dims
        sign = 1.0 if digest[4] & 1 else -1.0
        weight = 1.0 + min(3.0, len(token) / 12.0)
        vector[slot] += sign * weight
    norm = math.sqrt(sum(value * value for value in vector)) or 1.0
    return [round(value / norm, 7) for value in vector]


def cosine_similarity(left: list[float] | None, right: list[float] | None) -> float:
    if not left or not right or len(left) != len(right):
        return 0.0
    dot = sum(a * b for a, b in zip(left, right))
    norm_left = math.sqrt(sum(a * a for a in left)) or 1.0
    norm_right = math.sqrt(sum(b * b for b in right)) or 1.0
    return dot / (norm_left * norm_right)


@dataclass
class Embedder:
    provider: str | None = None
    model: str | None = None
    dimensions: int | None = None
    api_base: str | None = None

    def __post_init__(self) -> None:
        settings = get_settings()
        self.provider = self.provider or settings.embedding_provider
        self.model = self.model or settings.embedding_model
        self.dimensions = self.dimensions or settings.embedding_dimensions
        self.api_base = self.api_base if self.api_base is not None else settings.embedding_api_base
        self._external_available = bool(self.provider == "openai" and self.api_base and os.environ.get(settings.embedding_api_key_env))

    def embed_text(self, text: str) -> list[float]:
        if self._external_available:
            try:
                import httpx
                settings = get_settings()
                response = httpx.post(
                    f"{(self.api_base or '').rstrip('/')}/embeddings",
                    headers={"Authorization": f"Bearer {os.environ.get(settings.embedding_api_key_env, '')}"},
                    json={"model": self.model, "input": [text[:12000]]},
                    timeout=60.0,
                )
                response.raise_for_status()
                vector = response.json()["data"][0]["embedding"]
                if isinstance(vector, list) and len(vector) == self.dimensions:
                    return [float(value) for value in vector]
            except Exception:
                self._external_available = False
        return local_hash_embedding(text, self.dimensions)

    def embed_texts(self, texts: list[str], batch_size: int = 100) -> list[list[float]]:
        vectors: list[list[float]] = []
        for start in range(0, len(texts), batch_size):
            batch = texts[start:start + batch_size]
            if self._external_available:
                try:
                    import httpx
                    settings = get_settings()
                    response = httpx.post(
                        f"{(self.api_base or '').rstrip('/')}/embeddings",
                        headers={"Authorization": f"Bearer {os.environ.get(settings.embedding_api_key_env, '')}"},
                        json={"model": self.model, "input": [text[:12000] for text in batch]},
                        timeout=15.0,
                    )
                    response.raise_for_status()
                    data = response.json().get("data", [])
                    if len(data) == len(batch):
                        vectors.extend([float(v) for v in item["embedding"]] for item in data)
                        continue
                    self._external_available = False
                except Exception:
                    self._external_available = False
            vectors.extend(local_hash_embedding(text, self.dimensions) for text in batch)
        return vectors

    def embed_chunks(self, chunks: list[CodeChunk]) -> list[CodeChunk]:
        if not chunks:
            return chunks
        vectors = self.embed_texts([chunk.content for chunk in chunks])
        for chunk, vector in zip(chunks, vectors):
            chunk.embedding = vector
        return chunks
