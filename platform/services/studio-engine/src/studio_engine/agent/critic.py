from __future__ import annotations

from typing import Any


def critique_verification(prompt: str, verification: dict[str, Any]) -> str:
    reasons = list(verification.get("failedReasons") or [])
    if verification.get("ok"):
        return "All verification checks passed."
    parts = [f"Original request: {prompt}"]
    if reasons:
        parts.append("Verification failures:\n- " + "\n- ".join(str(reason) for reason in reasons[:5]))
    if verification.get("buildIssues"):
        parts.append("Build issues: " + "; ".join(str(item) for item in verification["buildIssues"][:3]))
    return "\n".join(parts)
