from __future__ import annotations

import re
from typing import Any

SENSITIVE_FILE_PATTERNS = (
    r"(^|/)\.env(\.|$)",
    r"(^|/)secrets?\.(json|ya?ml|txt)$",
    r"(^|/)credentials\.(json|ya?ml|txt)$",
    r"(^|/)keys?\.(json|pem|txt)$",
    r"(^|/)[^/]+\.pem$",
    r"(^|/)[^/]+\.key$",
    r"(^|/)id_rsa(\.pub)?$",
    r"(^|/)\.aws/credentials$",
    r"(^|/)\.npmrc$",
    r"(^|/)\.pypirc$",
)
_SECRET_PATTERNS = (
    re.compile(r"sk-[A-Za-z0-9_-]{16,}"),
    re.compile(r"pk_(live|test)_[A-Za-z0-9]{12,}"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"AIza[0-9A-Za-z_-]{20,}"),
    re.compile(r"xox[baprs]-[0-9A-Za-z-]{10,}"),
    re.compile(r"(?i)(api[_-]?key|secret|token|password|authorization)\s*[:=]\s*['\"]?([A-Za-z0-9_./+=-]{8,})['\"]?"),
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----"),
    re.compile(r"(?i)Bearer\s+[A-Za-z0-9._-]{16,}"),
)


def is_sensitive_path(path: str) -> bool:
    normalized = str(path or "").replace("\\", "/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    normalized = normalized.lower()
    return any(re.search(pattern, normalized) for pattern in SENSITIVE_FILE_PATTERNS)


def redact_secrets(value: str) -> str:
    text = str(value or "")
    for pattern in _SECRET_PATTERNS:
        if pattern.groups >= 2:
            text = pattern.sub(lambda m: f"{m.group(1)}=[REDACTED]", text)
        else:
            text = pattern.sub("[REDACTED]", text)
    # Redact email addresses in logs only when paired with password-like context; plain email in user content remains unless header.
    text = re.sub(r"(?i)(set-cookie|authorization)\s*:\s*[^\n]+", lambda m: f"{m.group(1)}: [REDACTED]", text)
    return text


def redact_value(value: Any) -> Any:
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for key, item in value.items():
            lowered = str(key).lower()
            if any(marker in lowered for marker in ("api_key", "apikey", "secret", "password", "authorization", "token", "credential")):
                out[key] = "[REDACTED]"
            else:
                out[key] = redact_value(item)
        return out
    if isinstance(value, list):
        return [redact_value(item) for item in value]
    return value


def redact_project_files(files: dict[str, str]) -> dict[str, str]:
    return {path: content for path, content in files.items() if not is_sensitive_path(path)}


def sanitize_terminal_output(output: str) -> str:
    return redact_secrets(output)
