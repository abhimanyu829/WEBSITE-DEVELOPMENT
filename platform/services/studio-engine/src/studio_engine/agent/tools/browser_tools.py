from __future__ import annotations

import json
from typing import Any

from bs4 import BeautifulSoup

from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.security.egress_policy import EgressPolicyError, validate_browser_preview_path


def _error(code: str, message: str, **extra) -> dict:
    return {"ok": False, "error_code": code, "error": message, **extra}


async def tool_preview_goto(runtime: ToolRuntime, path: str = "/") -> dict:
    try:
        safe_path = validate_browser_preview_path(path)
    except EgressPolicyError as exc:
        return _error(exc.code, str(exc))
    runtime.preview_path = safe_path
    for candidate in (f"index.html", f"{safe_path.lstrip('/')}/index.html", safe_path.lstrip("/")):
        if candidate in runtime.files:
            soup = BeautifulSoup(runtime.files[candidate], "html.parser")
            title = soup.title.get_text(strip=True) if soup.title else ""
            return {"ok": True, "status": 200, "title": title, "url": safe_path}
    if safe_path == "/" and "index.html" in runtime.files:
        soup = BeautifulSoup(runtime.files["index.html"], "html.parser")
        return {"ok": True, "status": 200, "title": soup.title.get_text(strip=True) if soup.title else "", "url": safe_path}
    return {"ok": False, "status": 404, "error_code": "NOT_FOUND", "error": f"Preview route {safe_path} not found.", "url": safe_path}


async def tool_click_element(runtime: ToolRuntime, selector: str) -> dict:
    if not selector or len(selector) > 200:
        return _error("VALIDATION_ERROR", "selector is required.")
    soup = BeautifulSoup(runtime.files.get("index.html", ""), "html.parser")
    try:
        element = soup.select_one(selector)
    except Exception:
        element = None
    if element is None and selector.startswith("#"):
        element = soup.find(id=selector[1:])
    if element is None:
        return _error("NOT_FOUND", f"Element not found: {selector}")
    html = runtime.files.get("index.html", "")
    inline_handler = bool(element.get("onclick") or element.get("onmouseover"))
    selector_id = element.get("id")
    selector_class = " ".join(element.get("class", []))
    script_text = "\n".join(script.get_text() for script in soup.find_all("script"))
    script_linked = any(marker in script_text for marker in ([selector_id] if selector_id else []) + ([f".{selector_class.split()[0]}"] if selector_class else []) + ["addEventListener", "onclick", "querySelector"])
    if not (inline_handler or script_linked):
        runtime.console_errors.append({"message": f"Element {selector} has no click handler", "line": None, "stack": None})
        return {"ok": True, "clicked": False, "error": "Element exists but no click handler was detected.", "selector": selector}
    runtime.metadata["last_clicked"] = selector
    runtime.metadata["last_click_effect"] = "handler-invoked"
    return {"ok": True, "clicked": True, "selector": selector, "effect": "handler-invoked"}


async def tool_get_console_errors(runtime: ToolRuntime) -> dict:
    errors: list[dict[str, Any]] = list(runtime.console_errors)
    html = runtime.files.get("index.html", "")
    soup = BeautifulSoup(html, "html.parser")
    for index, script in enumerate(soup.find_all("script")):
        code = script.get_text()
        if not code.strip():
            continue
        if code.count("{") != code.count("}") or code.count("(") != code.count(")"):
            errors.append({"message": f"Inline script #{index + 1} has unbalanced delimiters", "line": None, "stack": None})
    return {"ok": True, "errors": errors, "count": len(errors)}
