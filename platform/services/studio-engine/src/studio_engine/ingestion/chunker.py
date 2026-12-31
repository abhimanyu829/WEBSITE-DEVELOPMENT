from __future__ import annotations

import hashlib
from dataclasses import dataclass, field

from studio_engine.ingestion.tree_sitter_parser import ParsedFile, parse_file

try:
    import tiktoken
    _ENCODER = tiktoken.get_encoding("cl100k_base")
except Exception:  # pragma: no cover - tiktoken is optional fallback
    _ENCODER = None


def token_count(text: str) -> int:
    if _ENCODER is not None:
        try:
            return len(_ENCODER.encode(text))
        except Exception:
            pass
    return max(1, len(text) // 4)


@dataclass
class CodeChunk:
    file_path: str
    chunk_type: str
    symbol_name: str | None
    start_line: int
    end_line: int
    content: str
    content_sha256: str
    language: str | None
    tokens: int
    embedding: list[float] | None = None


def _chunk_type_for(symbol_type: str | None) -> str:
    mapping = {
        "function": "function", "method": "function", "class": "class", "component": "component",
        "route": "route", "interface": "type", "type": "type", "variable": "other",
        "style": "style", "module": "module", "doc": "doc",
    }
    return mapping.get(str(symbol_type), "other")


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="replace")).hexdigest()


def _split_oversized(lines: list[str], start_line: int, end_line: int, max_tokens: int = 1500) -> list[tuple[int, int, str]]:
    sliced_lines = lines[start_line - 1:end_line]
    # Fast estimate avoids O(N^2) tiktoken re-encoding on large HTML / minified JS files.
    est_total = sum(len(line) + 1 for line in sliced_lines) // 4
    if est_total <= max_tokens:
        content = "\n".join(sliced_lines)
        if len(content) <= max_tokens * 5:
            return [(start_line, end_line, content)]
    chunks: list[tuple[int, int, str]] = []
    current: list[str] = []
    current_start = start_line
    current_chars = 0
    max_chars = max_tokens * 4
    for offset, line in enumerate(sliced_lines):
        if len(line) > max_chars:
            if current:
                chunks.append((current_start, start_line + offset - 1, "\n".join(current)))
                current = []
                current_chars = 0
            chunks.append((start_line + offset, start_line + offset, line[:max_chars]))
            current_start = start_line + offset + 1
            continue
        line_cost = len(line) + 1
        if current and current_chars + line_cost > max_chars:
            chunks.append((current_start, start_line + offset - 1, "\n".join(current)))
            current = [line]
            current_chars = line_cost
            current_start = start_line + offset
        else:
            current.append(line)
            current_chars += line_cost
    if current:
        chunks.append((current_start, end_line, "\n".join(current)))
    return chunks


def chunk_file(path: str, content: str, *, parsed: ParsedFile | None = None, max_tokens: int = 1500) -> list[CodeChunk]:
    parsed = parsed or parse_file(path, content)
    lines = content.splitlines() or [""]
    is_minified = path.endswith((".mjs", ".min.js", ".min.css")) or (len(lines) <= 20 and len(content) > 40000)
    chunks: list[CodeChunk] = []
    used_ranges: list[tuple[int, int]] = []
    if not is_minified:
        for symbol in sorted(parsed.symbols, key=lambda item: (item.start_line, -item.end_line)):
            start = max(1, min(len(lines), symbol.start_line))
            end = max(start, min(len(lines), symbol.end_line))
            if end - start > 900:
                continue
            for chunk_start, chunk_end, text in _split_oversized(lines, start, end, max_tokens):
                chunks.append(CodeChunk(
                    file_path=path,
                    chunk_type=_chunk_type_for(symbol.symbol_type),
                    symbol_name=symbol.name,
                    start_line=chunk_start,
                    end_line=chunk_end,
                    content=text,
                    content_sha256=_sha(text),
                    language=parsed.language,
                    tokens=max(1, len(text) // 4),
                ))
            used_ranges.append((start, end))
    if not chunks:
        if is_minified:
            # Cap minified bundles to first ~24KB across chunks so retrieval stays sub-second.
            for idx, start_pos in enumerate(range(0, min(len(content), max_tokens * 16), max_tokens * 4)):
                text = content[start_pos:start_pos + max_tokens * 4]
                chunks.append(CodeChunk(path, "module", None, idx + 1, idx + 1, text, _sha(text), parsed.language, max(1, len(text) // 4)))
        else:
            for chunk_start, chunk_end, text in _split_oversized(lines, 1, len(lines), max_tokens):
                chunks.append(CodeChunk(path, "module", None, chunk_start, chunk_end, text, _sha(text), parsed.language, max(1, len(text) // 4)))
    # Merge tiny chunks with siblings in the same file when possible.
    merged: list[CodeChunk] = []
    for chunk in chunks:
        if merged and chunk.tokens < 50 and merged[-1].end_line + 3 >= chunk.start_line and merged[-1].tokens + chunk.tokens <= max_tokens:
            previous = merged[-1]
            previous.end_line = max(previous.end_line, chunk.end_line)
            previous.content = "\n".join(lines[previous.start_line - 1:previous.end_line])
            previous.content_sha256 = _sha(previous.content)
            previous.tokens = token_count(previous.content)
            if previous.symbol_name is None:
                previous.symbol_name = chunk.symbol_name
        else:
            merged.append(chunk)
    return merged


def chunk_files(files: dict[str, str], *, parsed_files: dict[str, ParsedFile] | None = None, max_tokens: int = 1500) -> list[CodeChunk]:
    chunks: list[CodeChunk] = []
    parsed_map = parsed_files or {}
    for path, content in sorted(files.items()):
        chunks.extend(chunk_file(path, content, parsed=parsed_map.get(path), max_tokens=max_tokens))
    return chunks
