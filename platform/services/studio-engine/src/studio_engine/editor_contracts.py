"""Small, dependency-free contracts shared by editor surfaces."""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import uuid4

MENTION = re.compile(r"@(preview|terminal)(?!:)|@(file|folder|symbol|codebase|docs|commit):([^\s]+)")


def parse_mentions(text: str) -> list[dict[str, str]]:
    return [{"kind": m.group(1) or m.group(2), "target": m.group(3) or "", "raw": m.group(0)} for m in MENTION.finditer(text)]


def sse_event(event_type: str, run_id: str, data: dict) -> str:
    import json
    envelope = {"id": str(uuid4()), "type": event_type, "timestamp": datetime.now(timezone.utc).isoformat(), "run_id": run_id, "data": data}
    return f"event: {event_type}\ndata: {json.dumps(envelope, separators=(',', ':'))}\n\n"


@dataclass(frozen=True)
class EditorError:
    code: str
    category: str
    severity: str
    message: str
    retryable: bool = False
    file: str | None = None
    line: int | None = None
    col: int | None = None

    def to_dict(self):
        return {k: v for k, v in self.__dict__.items() if v is not None}


def parse_tool_error(output: str) -> list[EditorError]:
    found = []
    patterns = [
        (r"^(.+?)\((\d+),(\d+)\): error (TS\d+):?\s*(.*)$", "BUILD_TS_ERROR", "build"),
        (r"^\s*at .+?\((.+?):(\d+):(\d+)\)", "RUNTIME_ERROR", "runtime"),
        (r"^(.+?):(\d+):(?:\s*error:)?\s*(.+)$", "TOOL_ERROR", "build"),
    ]
    for line in output.splitlines():
        for pattern, code, category in patterns:
            match = re.match(pattern, line)
            if match:
                groups = match.groups()
                if code == "RUNTIME_ERROR":
                    found.append(EditorError(code, category, "error", "Runtime stack failure", True, groups[0], int(groups[1]), int(groups[2])))
                elif code == "BUILD_TS_ERROR":
                    found.append(EditorError(code, category, "error", f"{groups[3]}: {groups[4]}", True, groups[0], int(groups[1]), int(groups[2])))
                else:
                    found.append(EditorError(code, category, "error", groups[2], True, groups[0], int(groups[1])))
                break
    return found


CRITICAL_PATTERNS = (
    re.compile(r"\b(?:sk|pk|ghp|AIza)[-_][A-Za-z0-9_-]{12,}"),
    re.compile(r"\beval\s*\(|\bFunction\s*\("),
    re.compile(r'''\b(?:readFileSync|readFile|writeFileSync|writeFile|open)\s*\(\s*['"](?:\.\./|/|[A-Za-z]:[\\/])'''),
    re.compile(r'''\b(?:password|secret|token|apiKey)\s*[:=]\s*['"][^'"]{6,}['"]''', re.I),
    re.compile(r'\bchild_process\.exec\s*\('),
    re.compile(r'dangerouslySetInnerHTML\s*=(?!.*(?:DOMPurify\.sanitize|sanitizeHtml)\()'),
    re.compile(r'''(?:query|execute)\s*\(\s*['"`](?:SELECT|UPDATE|INSERT|DELETE)\b.*(?:\+|\$\{)''', re.I),
)


def security_findings(files: dict[str, str]) -> list[EditorError]:
    findings = []
    for path, content in files.items():
        for number, line in enumerate(content.splitlines(), 1):
            for pattern in CRITICAL_PATTERNS:
                if pattern.search(line):
                    findings.append(EditorError("SECURITY_CRITICAL", "security", "critical", "Blocked unsafe source pattern", False, path, number))
                    break
    return findings


def introduced_findings(original, updated, paths):
    from collections import Counter
    result = []
    for path in paths:
        if path not in updated or original.get(path) == updated[path]:
            continue
        if path not in original and re.search(r'(?:^|/)api/.*/route\.[jt]s$', path):
            for block in re.split(r'(?m)^export\s+', updated[path]):
                if not re.match(r'(?:async\s+function|function|const)\s+(POST|PATCH|PUT|DELETE)\b', block):
                    continue
                if '/auth/' not in path and not re.search(r'\b(?:getCurrentSession|requireAuth|requireAuthContext|auth)\s*\(', block):
                    result.append(EditorError('SECURITY_CRITICAL', 'security', 'critical', 'Mutation requires authentication', file=path).to_dict())
                if '.json(' in block and not re.search(r'\.(?:safeParse|parse)\(', block):
                    result.append(EditorError('SECURITY_CRITICAL', 'security', 'critical', 'Request requires schema validation', file=path).to_dict())
        old = Counter(original.get(path, '').splitlines())
        lines = updated[path].splitlines()
        for finding in security_findings({path: updated[path]}):
            line = lines[finding.line - 1]
            if old[line]:
                old[line] -= 1
            else:
                result.append(finding.to_dict())
    return result


def review_warnings(original, updated, paths):
    from collections import Counter
    warnings = []
    rules = [
        (re.compile(r'console\.log\(.*\b(password|token|secret|apiKey)\b', re.I), 'Sensitive logging'),
        (re.compile(r'TODO:?.*\b(auth|csrf)\b', re.I), 'Unfinished authentication or CSRF check'),
        (re.compile(r'redirect\(\s*(?:req|request|params|query)\.'), 'Review redirect destination'),
        (re.compile(r'http://(?!localhost\b|127\.0\.0\.1\b|www\.w3\.org/)'), 'Insecure URL'),
    ]
    for path in paths:
        previous = Counter(original.get(path, '').splitlines())
        for number, line in enumerate(updated.get(path, '').splitlines(), 1):
            if previous[line]:
                previous[line] -= 1
                continue
            for pattern, message in rules:
                if pattern.search(line):
                    warnings.append({'file': path, 'line': number, 'message': message})
                    if len(warnings) == 20:
                        return warnings
    return warnings