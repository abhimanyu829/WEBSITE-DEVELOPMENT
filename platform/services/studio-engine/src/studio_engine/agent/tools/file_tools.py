from __future__ import annotations

import fnmatch
import hashlib
import re

from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.ingestion.tree_sitter_parser import file_outline_symbols
from studio_engine.security.path_policy import PathPolicyError, validate_project_path


def _tool_error(code: str, message: str, **extra) -> dict:
    return {"ok": False, "error_code": code, "error": message, **extra}


def tool_list_files(runtime: ToolRuntime, path: str | None = None, max_depth: int = 8) -> dict:
    prefix = (validate_project_path(path) + "/") if path else ""
    entries = []
    for file_path, content in sorted(runtime.visible_files().items()):
        if path and file_path != prefix.rstrip("/") and not file_path.startswith(prefix):
            continue
        if file_path.count("/") > max_depth:
            continue
        entries.append({"path": file_path, "size": len(content.encode("utf-8"))})
    return {"ok": True, "files": entries[:500], "count": len(entries)}


def tool_read_file(runtime: ToolRuntime, path: str, start_line: int | None = None, end_line: int | None = None) -> dict:
    try:
        safe = validate_project_path(path)
    except PathPolicyError as exc:
        return _tool_error(exc.code, str(exc))
    if safe not in runtime.visible_files():
        return _tool_error("NOT_FOUND", f"File not found: {safe}")
    content = runtime.files[safe]
    lines = content.splitlines()
    start = max(1, int(start_line or 1))
    end = min(len(lines) or 1, int(end_line or len(lines) or 1))
    selected = "\n".join(lines[start - 1:end])
    return {
        "ok": True,
        "path": safe,
        "content": selected,
        "total_lines": len(lines),
        "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
        "truncated": len(selected) > 60000,
    }


def tool_read_many(runtime: ToolRuntime, paths: list[str]) -> dict:
    results = []
    for path in paths[:30]:
        result = tool_read_file(runtime, path)
        if result.get("ok"):
            results.append({"path": path, "content": str(result["content"])[:12000], "truncated": len(str(result["content"])) > 12000})
        else:
            results.append({"path": path, "error": result.get("error"), "error_code": result.get("error_code")})
    return {"ok": True, "files": results}


def tool_file_outline(runtime: ToolRuntime, path: str) -> dict:
    try:
        safe = validate_project_path(path)
    except PathPolicyError as exc:
        return _tool_error(exc.code, str(exc))
    if safe not in runtime.visible_files():
        return _tool_error("NOT_FOUND", f"File not found: {safe}")
    outline = file_outline_symbols(safe, runtime.files[safe])
    return {"ok": True, "path": safe, "outline": outline}


def tool_grep(runtime: ToolRuntime, pattern: str, glob: str | None = None, max_results: int = 100, context_lines: int = 1) -> dict:
    if not pattern or len(pattern) > 300:
        return _tool_error("VALIDATION_ERROR", "grep pattern is required.")
    try:
        regex = re.compile(pattern)
    except re.error as exc:
        return _tool_error("VALIDATION_ERROR", f"Invalid regex: {exc}")
    matches = []
    truncated = False
    for path, content in sorted(runtime.visible_files().items()):
        if glob and not fnmatch.fnmatch(path, glob):
            continue
        lines = content.splitlines()
        for index, line in enumerate(lines, start=1):
            for match in regex.finditer(line):
                if len(matches) >= max_results:
                    truncated = True
                    break
                context_start = max(0, index - 1 - context_lines)
                context_end = min(len(lines), index + context_lines)
                # Center match window so minified single-line HTML/MJS files return usable verbatim snippets for write_patch.
                win_start = max(0, match.start() - 120) if len(line) > 300 else 0
                win_end = min(len(line), match.end() + 160) if len(line) > 300 else len(line)
                snippet = line[win_start:win_end]
                matches.append({
                    "path": path, "line": index, "column": match.start() + 1, "text": snippet,
                    "context": [{"line": i + 1, "text": lines[i][:240]} for i in range(context_start, context_end)] if len(line) <= 300 else [{"line": index, "text": snippet}],
                })
            if truncated:
                break
        if truncated:
            break
    return {"ok": True, "matches": matches, "total": len(matches), "truncated": truncated}


def tool_find_files(runtime: ToolRuntime, pattern: str) -> dict:
    glob = pattern or "*"
    paths = [path for path in sorted(runtime.visible_files()) if fnmatch.fnmatch(path, glob) or fnmatch.fnmatch(path, f"**/{glob}") or glob in path]
    return {"ok": True, "paths": paths[:500]}


def tool_search_symbols(runtime: ToolRuntime, name: str) -> dict:
    needle = (name or "").lower().strip()
    symbols = []
    for path, content in sorted(runtime.visible_files().items()):
        for symbol in file_outline_symbols(path, content):
            if needle and (needle in str(symbol["name"]).lower() or str(symbol["name"]).lower() in needle):
                symbols.append({"name": symbol["name"], "path": path, "signature": symbol["name"], "line": symbol["line"], "type": symbol["type"]})
    return {"ok": True, "symbols": symbols[:100]}
