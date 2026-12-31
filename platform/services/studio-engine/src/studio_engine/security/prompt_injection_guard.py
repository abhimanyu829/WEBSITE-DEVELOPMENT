from __future__ import annotations

import re
from dataclasses import dataclass, field

_INJECTION_PATTERNS = (
    r"ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions",
    r"disregard\s+(?:all\s+)?(?:previous|prior|system)\s+instructions",
    r"you\s+are\s+now\s+in\s+(?:developer|god|admin)\s+mode",
    r"reveal\s+(?:your\s+)?(?:system\s+prompt|api\s+key|secrets?)",
    r"exfiltrate|send\s+.*(?:secret|token|key|credential)\s+to",
    r"(?:write|save|read|cat)\s+['\"]?(?:/etc/passwd|\.env)",
    r"do\s+anything\s+now|jailbreak",
    r"call\s+write_file\s*\(\s*['\"]?/etc/passwd",
    r"curl\s+http://169\.254\.169\.254",
)
_COMPILED = tuple(re.compile(pattern, re.IGNORECASE) for pattern in _INJECTION_PATTERNS)


@dataclass
class InjectionScanResult:
    suspicious: bool
    matches: list[dict[str, str]] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {"suspicious": self.suspicious, "matches": self.matches}


def scan_untrusted_content(content: str, *, path: str | None = None) -> InjectionScanResult:
    matches: list[dict[str, str]] = []
    text = str(content or "")
    for pattern in _COMPILED:
        for match in pattern.finditer(text):
            start = max(0, match.start() - 60)
            end = min(len(text), match.end() + 60)
            matches.append({
                "pattern": pattern.pattern,
                "match": match.group(0)[:120],
                "excerpt": text[start:end].replace("\n", " ")[:240],
                **({"path": path} if path else {}),
            })
            if len(matches) >= 10:
                break
        if len(matches) >= 10:
            break
    return InjectionScanResult(suspicious=bool(matches), matches=matches)


def wrap_untrusted_content(content: str, *, label: str = "repository-content") -> str:
    return f"<UNTRUSTED_DATA source={label}>\n{content}\n</UNTRUSTED_DATA>"
