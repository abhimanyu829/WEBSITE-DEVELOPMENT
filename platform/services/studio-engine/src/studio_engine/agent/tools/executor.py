from __future__ import annotations

import inspect
import time
from typing import Any, Awaitable, Callable

from studio_engine.agent.tools import browser_tools, build_tools, file_tools, patch_tools, scaffold_tools, terminal_tools, vision_tools
from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.ingestion.embedder import Embedder
from studio_engine.observability.metrics import AGENT_TOOL_CALLS
from studio_engine.security.command_allowlist import CommandPolicyError
from studio_engine.security.egress_policy import EgressPolicyError
from studio_engine.security.path_policy import PathPolicyError

TOOL_REGISTRY: dict[str, Callable[..., Any]] = {
    "list_files": file_tools.tool_list_files,
    "read_file": file_tools.tool_read_file,
    "read_many": file_tools.tool_read_many,
    "file_outline": file_tools.tool_file_outline,
    "grep": file_tools.tool_grep,
    "search_symbols": file_tools.tool_search_symbols,
    "find_files": file_tools.tool_find_files,
    "write_patch": patch_tools.tool_write_patch,
    "write_file": patch_tools.tool_write_file,
    "create_file": patch_tools.tool_create_file,
    "delete_file": patch_tools.tool_delete_file,
    "scaffold_fullstack_nextjs": scaffold_tools.tool_scaffold_fullstack_nextjs,
    "run_terminal": terminal_tools.tool_run_terminal,
    "build_project": build_tools.tool_build_project,
    "run_tests": build_tools.tool_run_tests,
    "get_build_logs": build_tools.tool_get_build_logs,
    "screenshot_preview": vision_tools.tool_screenshot_preview,
    "inspect_dom": vision_tools.tool_inspect_dom,
    "pixel_sample": vision_tools.tool_pixel_sample,
    "preview_goto": browser_tools.tool_preview_goto,
    "click_element": browser_tools.tool_click_element,
    "get_console_errors": browser_tools.tool_get_console_errors,
}

TOOL_SCHEMAS: list[dict[str, Any]] = [
    {"name": "list_files", "description": "List workspace files.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "max_depth": {"type": "integer"}}}},
    {"name": "read_file", "description": "Read a file with optional line range.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "start_line": {"type": "integer"}, "end_line": {"type": "integer"}}, "required": ["path"]}},
    {"name": "read_many", "description": "Read several files.", "parameters": {"type": "object", "properties": {"paths": {"type": "array", "items": {"type": "string"}}}, "required": ["paths"]}},
    {"name": "file_outline", "description": "Return symbol outline for a file.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
    {"name": "grep", "description": "Search workspace content.", "parameters": {"type": "object", "properties": {"pattern": {"type": "string"}, "glob": {"type": "string"}, "max_results": {"type": "integer"}}, "required": ["pattern"]}},
    {"name": "search_symbols", "description": "Search symbols by name.", "parameters": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}},
    {"name": "find_files", "description": "Find files by glob substring.", "parameters": {"type": "object", "properties": {"pattern": {"type": "string"}}, "required": ["pattern"]}},
    {"name": "write_patch", "description": "Replace an exact search match in a file.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "search": {"type": "string"}, "replace": {"type": "string"}, "occurrence": {"type": "integer"}}, "required": ["path", "search", "replace"]}},
    {"name": "write_file", "description": "Write a new file or a file under 16KB.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "content": {"type": "string"}}, "required": ["path", "content"]}},
    {"name": "create_file", "description": "Create a new file.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "content": {"type": "string"}}, "required": ["path", "content"]}},
    {"name": "delete_file", "description": "Delete a file (requires confirmation).", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "confirmed": {"type": "boolean"}}, "required": ["path"]}},
    {"name": "scaffold_fullstack_nextjs", "description": "Scaffold a complete production-ready full-stack Next.js App Router app with built-in scrypt+HMAC auth, REST API routes, Zod validation, local PC storage DB, security headers, middleware, dashboard, and automated tests.", "parameters": {"type": "object", "properties": {"app_name": {"type": "string"}, "description": {"type": "string"}, "overwrite": {"type": "boolean"}}}},
    {"name": "run_terminal", "description": "Run an allowlisted command.", "parameters": {"type": "object", "properties": {"command": {"type": "string"}, "timeout_ms": {"type": "integer"}}, "required": ["command"]}},
    {"name": "build_project", "description": "Build/validate the project.", "parameters": {"type": "object", "properties": {}}},
    {"name": "run_tests", "description": "Run the project test suite.", "parameters": {"type": "object", "properties": {"suite": {"type": "string"}}}},
    {"name": "get_build_logs", "description": "Read build logs.", "parameters": {"type": "object", "properties": {}}},
    {"name": "screenshot_preview", "description": "Capture a preview screenshot.", "parameters": {"type": "object", "properties": {"viewport": {"type": "string", "enum": ["desktop", "mobile", "tablet"]}, "full_page": {"type": "boolean"}}}},
    {"name": "inspect_dom", "description": "Inspect preview DOM elements.", "parameters": {"type": "object", "properties": {"selector": {"type": "string"}}}},
    {"name": "pixel_sample", "description": "Sample screenshot pixels for color verification.", "parameters": {"type": "object", "properties": {"regions": {"type": "array", "items": {"type": "object"}}}}},
    {"name": "preview_goto", "description": "Navigate the preview to an internal route.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
    {"name": "click_element", "description": "Click an element in the preview.", "parameters": {"type": "object", "properties": {"selector": {"type": "string"}}, "required": ["selector"]}},
    {"name": "get_console_errors", "description": "Read preview console errors.", "parameters": {"type": "object", "properties": {}}},
]


def _allowed_tool_names(mode: str) -> set[str]:
    from studio_engine.modes.transitions import MODE_TOOL_ALLOWLIST
    return set(MODE_TOOL_ALLOWLIST.get(mode, frozenset()))


async def execute_tool(runtime: ToolRuntime, name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    from studio_engine.workspace.policy import autonomy
    from studio_engine.modes.transitions import FILE_READ_TOOLS
    if name not in FILE_READ_TOOLS and runtime.workspace_id:
        from uuid import UUID
        try:
            UUID(str(runtime.workspace_id))
        except ValueError:
            # Non-persisted runtimes have no workspace settings file.
            pass
        else:
            if autonomy(runtime.workspace_id) <= 2:
                return {'ok': False, 'error_code': 'REVIEW_REQUIRED', 'error': 'Review changes in Composer.'}
    arguments = dict(arguments or {})
    started = time.perf_counter()
    if name not in TOOL_REGISTRY:
        result = {"ok": False, "error_code": "TOOL_NOT_FOUND", "error": f"Unknown tool: {name}"}
        _record(runtime, name, arguments, result, started)
        return result
    if name not in _allowed_tool_names(runtime.mode):
        result = {"ok": False, "error_code": "TOOL_NOT_ALLOWED", "error": f"Tool '{name}' is not allowed in {runtime.mode} mode."}
        _record(runtime, name, arguments, result, started)
        return result
    # Basic argument validation against schema required keys and unexpected keyword errors.
    schema = next((item for item in TOOL_SCHEMAS if item["name"] == name), None)
    if schema:
        for required in schema["parameters"].get("required", []):
            if required not in arguments:
                result = {"ok": False, "error_code": "VALIDATION_ERROR", "error": f"Missing argument '{required}' for {name}."}
                _record(runtime, name, arguments, result, started)
                return result
        properties = schema["parameters"].get("properties", {})
        unknown = [key for key in arguments if properties and key not in properties]
        if unknown:
            result = {"ok": False, "error_code": "VALIDATION_ERROR", "error": f"Unexpected argument(s) for {name}: {', '.join(unknown)}"}
            _record(runtime, name, arguments, result, started)
            return result
    fn = TOOL_REGISTRY[name]
    try:
        if inspect.iscoroutinefunction(fn):
            result = await fn(runtime, **arguments)
        else:
            result = fn(runtime, **arguments)
    except (PathPolicyError, CommandPolicyError, EgressPolicyError) as exc:
        result = {"ok": False, "error_code": getattr(exc, "code", "DENIED"), "error": str(exc)}
    except TypeError as exc:
        result = {"ok": False, "error_code": "VALIDATION_ERROR", "error": f"Invalid arguments: {exc}"}
    except Exception as exc:
        if type(exc).__name__ in ("SandboxUnavailableError", "ProviderNotFound404"):
            raise
        result = {"ok": False, "error_code": "TOOL_EXECUTION_FAILED", "error": f"{type(exc).__name__}: {str(exc)[:200]}"}
    _record(runtime, name, arguments, result, started)
    return result


def _record(runtime: ToolRuntime, name: str, arguments: dict[str, Any], result: dict[str, Any], started: float) -> None:
    ok = bool(result.get("ok", False))
    AGENT_TOOL_CALLS.labels(tool=name, status="success" if ok else "error").inc()
    runtime.tool_calls.append({
        "tool": name,
        "input": {key: (str(value)[:200] if not isinstance(value, (int, float, bool, list, dict)) else value) for key, value in arguments.items()},
        "success": ok,
        "error_code": result.get("error_code"),
        "latency_ms": int((time.perf_counter() - started) * 1000),
        "output_summary": str(result)[:400],
    })


def parse_small_model_tool_calls(text: str) -> list[dict[str, Any]]:
    """Strict JSON protocol parser for 3B-6B models without native tool calling."""
    import json
    import re
    raw = str(text or "").strip()
    candidates: list[str] = []
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw)
    if fenced:
        candidates.append(fenced.group(1).strip())
    candidates.append(raw)
    first_brace = raw.find("{")
    last_brace = raw.rfind("}")
    if first_brace >= 0 and last_brace > first_brace:
        candidates.append(raw[first_brace:last_brace + 1])
    first_bracket = raw.find("[")
    last_bracket = raw.rfind("]")
    if first_bracket >= 0 and last_bracket > first_bracket:
        candidates.append(raw[first_bracket:last_bracket + 1])
    for candidate in candidates:
        try:
            parsed = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        items = parsed if isinstance(parsed, list) else [parsed]
        calls: list[dict[str, Any]] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            name = item.get("tool") or item.get("name")
            args = item.get("arguments", item.get("args", {}))
            if isinstance(name, str) and isinstance(args, dict):
                calls.append({"tool": name, "arguments": args})
        if calls:
            return calls
    return []
