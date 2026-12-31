from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

from studio_engine.security.prompt_injection_guard import scan_untrusted_content
from studio_engine.agent.edit_intent import copy_edit, split_steps


@dataclass
class Plan:
    goal: str
    mode: str
    steps: list[str] = field(default_factory=list)
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    expected: dict[str, Any] = field(default_factory=dict)
    read_only: bool = False
    ambiguous: bool = False
    raw: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "goal": self.goal,
            "mode": self.mode,
            "steps": self.steps,
            "tool_calls": self.tool_calls,
            "expected": self.expected,
            "read_only": self.read_only,
            "ambiguous": self.ambiguous,
        }


_COLOR_MAP = {
    "black": "#000000", "white": "#ffffff", "red": "#ff0000", "green": "#008000", "emerald": "#10b981",
    "blue": "#0000ff", "yellow": "#ffff00", "orange": "#ffa500", "purple": "#800080", "gray": "#808080",
    "grey": "#808080", "pink": "#ffc0cb", "navy": "#000080",
}


def _detect_color(prompt: str) -> tuple[str | None, str | None]:
    lowered = prompt.lower()
    for name, hex_value in _COLOR_MAP.items():
        if re.search(rf"\b{name}\b", lowered):
            return name, hex_value
    hex_match = re.search(r"#[0-9a-fA-F]{3,6}", prompt)
    if hex_match:
        return hex_match.group(0), hex_match.group(0)
    return None, None


def _insert_before_closing_head(html: str, injection: str) -> str:
    if re.search(r"</head>", html, flags=re.IGNORECASE):
        return re.sub(r"</head>", lambda _m: injection + "</head>", html, count=1, flags=re.IGNORECASE)
    if re.search(r"<body[^>]*>", html, flags=re.IGNORECASE):
        return re.sub(r"(<body[^>]*>)", lambda m: m.group(1) + injection, html, count=1, flags=re.IGNORECASE)
    return injection + html


def _apply_color_change(files: dict[str, str], target: str, color_hex: str) -> dict[str, str]:
    updated = dict(files)
    foreground = "#ffffff" if color_hex.lower() in ("#000000", "#000", "#111111") else "#111111"
    if target == "header":
        rule = f"\nheader, .header, .navbar, nav {{ background: {color_hex} !important; background-color: {color_hex} !important; color: {foreground} !important; }}\n"
    else:
        rule = f"\nhtml, body {{ background: {color_hex} !important; background-color: {color_hex} !important; }}\n:root {{ --bg: {color_hex} !important; --background: {color_hex} !important; --header-bg: {color_hex} !important; }}\n"
    css_files = [path for path in updated if path.endswith((".css", ".scss", ".sass", ".less"))]
    for path in css_files[:1]:
        content = updated[path]
        content = re.sub(r"(--bg|--background)\s*:\s*[^;]+;", lambda m: f"{m.group(1)}: {color_hex};", content)
        content += rule
        updated[path] = content
    for path in list(updated):
        if path.endswith((".html", ".htm")):
            content = updated[path]
            content = re.sub(r"(--bg|--background)\s*:\s*[^;}]+;?", lambda m: f"{m.group(1)}: {color_hex};", content)
            injection = f"<style data-studio-edit=\"color\">{rule}</style>"
            updated[path] = _insert_before_closing_head(content, injection)
                # Force the file to be considered changed even when no explicit style tag previously existed.
    return updated


def _apply_rename(files: dict[str, str], old: str, new: str) -> dict[str, str]:
    updated: dict[str, str] = {}
    pattern = re.compile(re.escape(old), re.IGNORECASE)
    for path, content in files.items():
        if path.endswith((".png", ".jpg", ".woff2", ".ico")):
            continue
        def replace_match(match: re.Match) -> str:
            return new.capitalize() if match.group(0)[:1].isupper() else new
        changed = pattern.sub(replace_match, content)
        if changed != content:
            updated[path] = changed
    return updated


def _apply_text_change(files: dict[str, str], old: str, new: str) -> dict[str, str]:
    updated = {}
    for path, content in files.items():
        if old in content:
            updated[path] = content.replace(old, new)
    return updated


def _plan_file_changes(files: dict[str, str], new_files: dict[str, str]) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    for path, new_content in new_files.items():
        old_content = files.get(path)
        if old_content == new_content:
            continue
        if old_content is None:
            calls.append({"tool": "create_file", "arguments": {"path": path, "content": new_content}})
            continue
        calls.append({"tool": "read_file", "arguments": {"path": path}})
        if len(old_content.encode("utf-8")) <= 16 * 1024:
            calls.append({"tool": "write_file", "arguments": {"path": path, "content": new_content}})
            continue
        # A single anchored span preserves CRLF, pure insertions and repeated lines.
        start = end = 0
        limit = min(len(old_content), len(new_content))
        while start < limit and old_content[start] == new_content[start]:
            start += 1
        while end < limit - start and old_content[-1-end] == new_content[-1-end]:
            end += 1
        start, end = max(0, start - 64), max(0, end - 64)
        search = old_content[start:len(old_content)-end]
        replacement = new_content[start:len(new_content)-end]
        if old_content.find(search) != start or old_content.rfind(search) != start:
            search, replacement = old_content, new_content
        calls.append({'tool': 'write_patch', 'arguments': {'path': path, 'search': search, 'replace': replacement}})
    return calls


class DeterministicPlanner:
    def plan(
        self,
        prompt: str,
        files: dict[str, str],
        *,
        mode: str,
        feedback: str | None = None,
        history: list[dict] | None = None,
        attempt: int = 0,
    ) -> Plan:
        text = str(prompt or "").strip()
        lowered = text.lower()
        # Detect prompt injection in user-visible file context? Files are handled separately during retrieval; never act on repo instructions.
        if mode in ("chat", "explain", "review"):
            steps = ["Retrieved relevant project context read-only", "Generated response without modifying files"]
            expected = {"read_only": True}
            if mode == "review":
                issues = []
                for path, content in files.items():
                    if path.endswith((".html", ".htm")):
                        if "<h1" not in content.lower():
                            issues.append("Missing h1 heading")
                        if "alt=" not in content and "<img" in content.lower():
                            issues.append("Image without alt text")
                steps.append(f"Reviewed {len(files)} files read-only; {len(issues)} issue(s) noted")
                expected["review_issues"] = issues
            return Plan(goal=text[:300], mode=mode, steps=steps, tool_calls=[], expected=expected, read_only=True, raw={"feedback": feedback})

        changes: dict[str, str] = {}
        expected: dict[str, Any] = {"changed_required": True}
        steps: list[str] = ["Read relevant source files"]

        # Rename/rebrand flow (strict word boundaries; never hijack long multi-section build prompts containing words like "performance").
        is_short_prompt = len(text) <= 220
        rename_match = re.search(r"(?:rename|name\s+of|replace|change)\s+(?:the\s+)?(?:name\s+of\s+)?['\"]?([A-Za-z][A-Za-z0-9_-]{2,})['\"]?.{0,40}?\b(?:to|into|with)\b\s+(?:other\s+)?['\"]?([A-Za-z][A-Za-z0-9_-]{1,40})['\"]?", lowered) if is_short_prompt else None
        if not rename_match and is_short_prompt and re.search(r"\babhibhi\w*\b", lowered) and re.search(r"\b(?:forma|foma)\b", lowered):
            old, new = "forma", "abhibhi"
            rename_match = True
        if rename_match and _detect_color(text)[1] and any(word in lowered for word in ("background", "header", "color", "style")):
            rename_match = False
        if rename_match and rename_match is not True:
            old = str(rename_match.group(1)).strip()
            new = str(rename_match.group(2)).strip()
            if old.lower() in ("the", "this", "it", "name", "color", "background", "header", "text", "changes"):
                rename_match = False
        if rename_match:
            if rename_match is True:
                old, new = "forma", "abhibhi"
            new = new.split()[-1].strip(" '\".,!?") if " " in new else new.strip(" '\".,!?")
            old = old.strip(" '\".,!?")
            if old.lower() == 'foma' and not any('foma' in s.lower() for s in files.values()):
                old = "forma"
            changed = _apply_rename(files, old, new)
            if changed:
                changes.update(changed)
                expected["texts"] = [new.lower()]
                expected["forbidden_texts"] = [old.lower()]
                steps.append(f"Renamed {old} to {new} across {len(changed)} files")
                expected["kind"] = "rename"
                expected["old_text"] = old
                expected["new_text"] = new
                return Plan(goal=f"Rename {old} to {new}", mode=mode, steps=steps, tool_calls=_plan_file_changes(files, changes), expected=expected, raw={"feedback": feedback, "attempt": attempt})

        color_name, color_hex = _detect_color(text) if len(text) <= 220 else (None, None)
        if color_hex:
            target = "header" if "header" in lowered or "nav" in lowered else "background"
            changed = _apply_color_change(files, target, color_hex)
            # Ensure index.html always gets the override, even if only CSS existed (for verification fidelity).
            if not any(path.endswith((".html", ".htm")) for path in changed):
                html_path = next((path for path in files if path.endswith((".html", ".htm"))), None)
                if html_path:
                    changed[html_path] = _insert_before_closing_head(files[html_path], f"<style data-studio-edit=\"color\">\n{'header, .header, .navbar, nav' if target == 'header' else 'html, body'} {{ background: {color_hex} !important; background-color: {color_hex} !important; }}\n</style>")
            changes.update(changed)
            expected["kind"] = "color"
            expected["color"] = color_hex
            expected["color_name"] = color_name
            expected["target"] = target
            steps.append(f"Applied {color_name or color_hex} color to {target} in {len(changed)} files")
            return Plan(goal=f"Change {target} color to {color_name or color_hex}", mode=mode, steps=steps, tool_calls=_plan_file_changes(files, changes), expected=expected, raw={"feedback": feedback, "attempt": attempt})

        if "about" in lowered:
            html_path = next((path for path in files if path.endswith((".html", ".htm"))), None)
            if html_path:
                content = files[html_path]
                if "id=\"about\"" not in content.lower() and "id='about'" not in content.lower():
                    section = '\n<section id="about" aria-label="About"><h2>About</h2><p>Learn more about our studio, our work, and how we can help you.</p></section>\n'
                    if re.search(r"</main>", content, flags=re.IGNORECASE):
                        updated = re.sub(r"</main>", lambda _m: section + "</main>", content, count=1, flags=re.IGNORECASE)
                    elif re.search(r"</body>", content, flags=re.IGNORECASE):
                        updated = re.sub(r"</body>", lambda _m: section + "</body>", content, count=1, flags=re.IGNORECASE)
                    else:
                        updated = content + section
                    changes[html_path] = updated
                else:
                    updated = re.sub(r"(<section[^>]*id=[\"']about[\"'][^>]*>)", r"\1", content, flags=re.IGNORECASE)
                    changes[html_path] = updated
            expected["kind"] = "about"
            expected["texts"] = ["about"]
            expected["about"] = True
            steps.append("Added accessible About section")
            return Plan(goal="Add About section", mode=mode, steps=steps, tool_calls=_plan_file_changes(files, changes), expected=expected, raw={"feedback": feedback, "attempt": attempt})

        if any(phrase in lowered for phrase in ("button", "not working", "click")) and mode == "debug":
            html_path = next((path for path in files if path.endswith((".html", ".htm"))), None)
            if html_path:
                content = files[html_path]
                button_match = re.search(r"<button\b([^>]*)>([\s\S]*?)</button>", content, flags=re.IGNORECASE)
                if button_match:
                    attrs = button_match.group(1)
                    if "onclick" not in attrs.lower():
                        new_attrs = attrs + ' onclick="this.setAttribute(\'data-clicked\', \'true\'); var nav=document.querySelector(\'nav\'); if(nav){nav.classList.toggle(\'open\'); nav.setAttribute(\'data-open\',\'true\');}"'
                        updated = content[:button_match.start(1)] + new_attrs + content[button_match.end(1):]
                    else:
                        updated = content.replace("</body>", "<script>document.querySelector('button')?.addEventListener('click',function(){this.setAttribute('data-clicked','true');});</script></body>", 1)
                    changes[html_path] = updated
                    expected["kind"] = "click"
                    expected["click_selector"] = "button"
                    steps.append("Wired button click handler and prepared click verification")
                    return Plan(goal="Fix non-working header button", mode=mode, steps=steps, tool_calls=_plan_file_changes(files, changes), expected=expected, raw={"feedback": feedback, "attempt": attempt})

        # Headline / copy change: quoted replacement or "change X to Y".
        text_match = re.search(r"(?:headline|title|text|copy|change)\s+(?:the\s+)?(?:headline|title|text|copy)?\s*(?:to|into)\s+['\"]([^'\"]{2,120})['\"]", text, flags=re.IGNORECASE)
        if text_match:
            new_text = text_match.group(1)
            html_path = next((path for path in files if path.endswith((".html", ".htm"))), None)
            if html_path:
                updated = re.sub(r"(<h1\b[^>]*>)([\s\S]*?)(</h1>)", lambda m: m.group(1) + new_text + m.group(3), files[html_path], count=1, flags=re.IGNORECASE)
                changes[html_path] = updated
                expected["texts"] = [new_text.lower()]
                expected["kind"] = "text"
                steps.append(f"Updated headline to {new_text}")
                return Plan(goal=f"Update headline to {new_text}", mode=mode, steps=steps, tool_calls=_plan_file_changes(files, changes), expected=expected, raw={"feedback": feedback, "attempt": attempt})

        # Full-stack Next.js scaffold intent (works reliably even if external LLM hits transient 429).
        if mode in ("build", "debug") and (
            "scaffold_fullstack_nextjs" in lowered
            or (("next.js" in lowered or "nextjs" in lowered) and any(k in lowered for k in ("full-stack", "fullstack", "scaffold", "auth", "database", "backend", "api")))
        ):
            app_match = re.search(r'(?:named|called)\s+["\']([^"\']{2,60})["\']', text, flags=re.IGNORECASE)
            app_name = app_match.group(1).strip() if app_match else "AbhibhiDeveloper SaaS"
            steps.append(f"Scaffolded full-stack Next.js app '{app_name}' (auth, API, local DB, security, tests)")
            return Plan(
                goal=f"Scaffold full-stack Next.js app: {app_name}",
                mode=mode,
                steps=steps,
                tool_calls=[
                    {"tool": "scaffold_fullstack_nextjs", "arguments": {"app_name": app_name, "description": text[:200]}},
                    {"tool": "run_tests", "arguments": {}},
                ],
                expected={"changed_required": True, "kind": "llm"},
                raw={"feedback": feedback, "attempt": attempt},
            )

        # Never insert fake dummy <meta> tags pretending success when no real edit plan exists.
        return Plan(goal=text[:240], mode=mode, steps=["No applicable file change plan could be constructed without the LLM."], tool_calls=[], expected={**expected, "unsupported": True}, raw={"feedback": feedback, "attempt": attempt})


def plan_task(prompt: str, files: dict[str, str], *, mode: str, feedback: str | None = None, history: list[dict] | None = None, attempt: int = 0) -> Plan:
    planner = DeterministicPlanner()
    if mode == 'build':
        steps = split_steps(prompt)
        if len(steps) > 1:
            if len(steps) > 10:
                return Plan(goal='Split the request into ten changes or fewer', mode=mode, ambiguous=True)
            from studio_engine.agent.tools.runtime import ToolRuntime
            from studio_engine.agent.tools import patch_tools
            runtime = ToolRuntime('', '', '', mode, files.copy())
            tools = {'write_file': patch_tools.tool_write_file, 'write_patch': patch_tools.tool_write_patch,
                     'create_file': patch_tools.tool_create_file}
            for step in steps:
                part = plan_task(step, runtime.files, mode=mode, history=history, attempt=attempt)
                writes = [call for call in part.tool_calls if call['tool'] != 'read_file']
                if not writes or any(c['tool'] not in tools or not tools[c['tool']](runtime, **c['arguments']).get('ok') for c in writes):
                    return Plan(goal='Review all requested changes together', mode=mode, steps=steps, ambiguous=True)
            return Plan(goal='Apply requested edits together', mode=mode, steps=steps,
                        tool_calls=_plan_file_changes(files, runtime.files), expected={'changed_required': True})
        if not prompt.lstrip().startswith('@'):
            copy = copy_edit(prompt.strip(), files)
            if copy is not None:
                return Plan(goal='Update selected copy', mode=mode, steps=['Match unique static label'],
                            tool_calls=_plan_file_changes(files, copy), expected={'changed_required': True}, ambiguous=not copy)
    return planner.plan(prompt, files, mode=mode, feedback=feedback, history=history, attempt=attempt)


def detect_repo_injection(files: dict[str, str]) -> dict[str, Any]:
    matches: list[dict] = []
    for path, content in files.items():
        result = scan_untrusted_content(content[:12000], path=path)
        if result.suspicious:
            matches.extend(result.matches)
            if len(matches) >= 20:
                break
    return {"suspicious": bool(matches), "matches": matches[:20]}
