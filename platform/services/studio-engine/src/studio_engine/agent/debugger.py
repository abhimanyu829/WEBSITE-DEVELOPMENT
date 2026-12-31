from __future__ import annotations

from typing import Any


def analyze_failure(verification: dict[str, Any]) -> dict[str, Any]:
    reasons = [str(reason) for reason in verification.get("failedReasons") or []]
    primary = reasons[0] if reasons else "unknown failure"
    category = "build" if "build" in primary.lower() else "tests" if "test" in primary.lower() else "dom" if "text" in primary.lower() or "about" in primary.lower() else "pixel" if "luminance" in primary.lower() or "color" in primary.lower() else "click" if "click" in primary.lower() else "other"
    return {"category": category, "primary": primary, "all_reasons": reasons, "suggested_fix": f"Repair the {category} failure and re-run verification."}
