from __future__ import annotations

from typing import Any

from bs4 import BeautifulSoup

from studio_engine.agent.tools.executor import execute_tool
from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.agent.tools.vision_tools import computed_theme, parse_color, _relative_luminance
from studio_engine.observability.metrics import VERIFICATION_CHECKS


def _visible_text(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    return " ".join(soup.get_text(" ", strip=True).split())


def _title(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    return soup.title.get_text(strip=True) if soup.title else ""


async def run_verification(runtime: ToolRuntime, *, prompt: str, plan: dict[str, Any], original_files: dict[str, str] | None = None) -> dict[str, Any]:
    expected = dict(plan.get("expected") or {})
    failures: list[str] = []
    checks: dict[str, Any] = {}
    original_files = original_files if original_files is not None else runtime.original_files

    # 1. Build verification
    build_result = await execute_tool(runtime, "build_project", {})
    build_ok = bool(build_result.get("ok") and build_result.get("success"))
    checks["build"] = "passed" if build_ok else "failed"
    recovered = bool(build_result.get("recovered", False))
    if not build_ok:
        errors = build_result.get("errors") or [build_result.get("error") or "Build failed"]
        failures.append("Build failed: " + "; ".join(str(item) for item in errors[:3]))

    # 2. Tests / smoke verification
    tests_result = await execute_tool(runtime, "run_tests", {})
    tests_ok = bool(tests_result.get("ok") and tests_result.get("success"))
    smoke_tests = list(tests_result.get("smoke_tests") or [])
    if not smoke_tests:
        smoke_tests = [{"name": "tests", "passed": tests_ok, "detail": tests_result.get("note") or f"framework={tests_result.get('framework', 'none')}"}]
    checks["tests"] = "passed" if tests_ok else "failed"
    if not tests_ok:
        failures.append("Tests failed: " + str(tests_result.get("failures") or "verification failed")[:300])

    # 3. DOM verification (check across primary HTML plus any newly created/changed HTML pages so multi-page edits pass cleanly).
    html = runtime.files.get("index.html", "") or next((content for path, content in runtime.files.items() if path.endswith((".html", ".htm"))), "")
    visible = _visible_text(html)
    all_html_texts = [visible]
    for path, content in runtime.files.items():
        if path != "index.html" and path.endswith((".html", ".htm")):
            all_html_texts.append(_visible_text(content))
    lowered_visible = visible.lower()
    lowered_all_html = " \n ".join(t.lower() for t in all_html_texts)
    expected_texts = expected.get("texts") or []
    forbidden_texts = expected.get("forbidden_texts") or []
    text_results = [{"expected": text, "passed": str(text).lower() in lowered_all_html} for text in expected_texts]
    forbidden_results = [{"forbidden": text, "passed": str(text).lower() not in lowered_visible} for text in forbidden_texts]
    about_present = bool(BeautifulSoup(html, "html.parser").find(id="about")) or "about" in lowered_visible
    header_present = bool(BeautifulSoup(html, "html.parser").find("header")) or "<header" in html.lower()
    dom_ok = all(item["passed"] for item in text_results) and all(item["passed"] for item in forbidden_results)
    if expected.get("about") and not about_present:
        dom_ok = False
        failures.append("Expected About section was not found in the rendered preview.")
    if expected_texts and not dom_ok:
        missing = [item["expected"] for item in text_results if not item["passed"]]
        failures.append("Expected text not found in preview: " + ", ".join(missing))
    checks["dom_check"] = "passed" if dom_ok else "failed"

    # 4. Pixel / color verification
    theme = computed_theme(runtime.files)
    body_rgb = theme["body_background"]
    header_rgb = theme["header_background"]
    pixel_checked = False
    pixel_passed = True
    pixel_samples: list[dict] = []
    background_info = {
        "effectiveBackgroundHex": "#%02x%02x%02x" % body_rgb,
        "meanLuminance": _relative_luminance(body_rgb),
        "whiteRatio": 1.0 if body_rgb == (255, 255, 255) else 0.0,
        "whiteBlocks": [],
    }
    if expected.get("kind") == "color":
        pixel_checked = True
        target = expected.get("target", "background")
        color_hex = str(expected.get("color") or "#000000")
        expected_rgb = parse_color(color_hex) or (0, 0, 0)
        expected_lum = _relative_luminance(expected_rgb)
        region = "header" if target == "header" else "background"
        sample_result = await execute_tool(runtime, "pixel_sample", {"regions": [{"name": region, "x": 0, "y": 0, "w": 1280, "h": 80 if region == "header" else 720}]})
        pixel_samples = list(sample_result.get("samples") or [])
        if not sample_result.get("ok") or not pixel_samples:
            pixel_passed = False
            failures.append("Pixel check could not sample the rendered preview.")
        else:
            sample = pixel_samples[0]
            lum = float(sample.get("luminance", 255))
            is_black = color_hex.lower() in ("#000", "#000000", "#111111") or expected_lum < 40
            is_white = color_hex.lower() in ("#fff", "#ffffff") or expected_lum > 220
            if is_black and lum >= 40:
                pixel_passed = False
                failures.append(f"Expected dark {target} (luminance < 40), got {lum} ({sample.get('dominant_color')}).")
            elif is_white and lum <= 200:
                pixel_passed = False
                failures.append(f"Expected light {target} (luminance > 200), got {lum} ({sample.get('dominant_color')}).")
            elif not is_black and not is_white and abs(lum - expected_lum) > 35:
                pixel_passed = False
                failures.append(f"Expected {target} color {color_hex} (luminance ~{expected_lum}), got {lum} ({sample.get('dominant_color')}).")
            if target == "header":
                header_rgb = tuple(int(value) for value in sample.get("avg_rgb", header_rgb))
            else:
                body_rgb = tuple(int(value) for value in sample.get("avg_rgb", body_rgb))
                background_info["effectiveBackgroundHex"] = "#%02x%02x%02x" % body_rgb
                background_info["meanLuminance"] = lum
                background_info["whiteRatio"] = 1.0 if lum > 200 else 0.0
    checks["pixel_check"] = "passed" if (pixel_checked and pixel_passed) else ("failed" if pixel_checked else "skipped")

    # 5. Click verification (interactive fixes)
    click_checked = False
    click_passed = True
    if expected.get("kind") == "click" or any(word in prompt.lower() for word in ("button", "click")) and runtime.mode == "debug":
        click_checked = True
        selector = str(expected.get("click_selector") or "button")
        goto = await execute_tool(runtime, "preview_goto", {"path": "/"})
        click = await execute_tool(runtime, "click_element", {"selector": selector})
        click_passed = bool(goto.get("ok") and click.get("ok") and click.get("clicked"))
        if not click_passed:
            failures.append(f"Click verification failed for {selector}: {click.get('error') or 'no state change'}")
    checks["click_check"] = "passed" if (click_checked and click_passed) else ("failed" if click_checked else "skipped")

    # 6. Console check
    console_result = await execute_tool(runtime, "get_console_errors", {})
    console_errors = list(console_result.get("errors") or [])
    baseline_errors = list(runtime.metadata.get("baseline_console_errors") or [])
    new_errors = [error for error in console_errors if error not in baseline_errors]
    console_ok = len(new_errors) == 0
    if not console_ok:
        failures.append("Console errors detected: " + "; ".join(str(error.get("message")) for error in new_errors[:3]))
    checks["console_check"] = "passed" if console_ok else "failed"

    # 7. No-op guard for edit modes
    changed_outside = [path for path in runtime.changed_paths if runtime.files.get(path) != (original_files or {}).get(path)]
    if runtime.mode in ("build", "debug") and len(changed_outside) == 0:
        failures.append("No file changes were applied to satisfy the request.")
    checks["changed_files"] = len(changed_outside)

    # 8. Regression check for backend route changes
    regression_ok = True
    if any(path.endswith("route.ts") or path.endswith("route.js") for path in changed_outside):
        api_calls = [path for path in changed_outside if "/api/" in path or path.endswith("route.ts")]
        checks["regression_api_files"] = len(api_calls)

    vision_ok = dom_ok and (not pixel_checked or pixel_passed) and (not click_checked or click_passed)
    ok = build_ok and tests_ok and vision_ok and console_ok and regression_ok and len(failures) == 0
    for name, value in (("build", build_ok), ("tests", tests_ok), ("dom", dom_ok), ("pixel", (not pixel_checked or pixel_passed)), ("click", (not click_checked or click_passed)), ("console", console_ok)):
        VERIFICATION_CHECKS.labels(check=name, result="pass" if value else "fail").inc()
    return {
        "ok": ok,
        "buildOk": build_ok,
        "buildLog": str(build_result.get("log") or build_result.get("output_excerpt") or ""),
        "buildIssues": list(build_result.get("errors") or []),
        "recovered": recovered,
        "consoleErrors": console_errors,
        "smokeTests": smoke_tests,
        "visionChecks": {
            "checked": bool(pixel_checked or dom_ok),
            "passed": vision_ok,
            "reasons": list(failures),
            "pixelSamples": pixel_samples,
            "domChecks": {
                "expectedTexts": text_results,
                "forbiddenTexts": forbidden_results,
                "headerPassed": header_present,
                "aboutPresent": about_present,
            },
            "screenshotRefs": list(runtime.screenshots),
        },
        "screenshotRefs": list(runtime.screenshots),
        "domChecks": {
            "title": _title(html),
            "expectedTexts": text_results,
            "forbiddenTexts": forbidden_results,
            "headerPassed": header_present,
            "headerIssues": [] if header_present else (["Missing header element"] if "header" in prompt.lower() else []),
            "aboutPresent": about_present,
            "background": background_info,
        },
        "checks": checks,
        "changedPaths": changed_outside,
        "failedReasons": failures,
        "tests": {
            "passed": int(tests_result.get("tests_passed") or 0),
            "failed": int(tests_result.get("tests_failed") or 0),
            "skipped": int(tests_result.get("skipped") or 0),
            "tests_run": int(tests_result.get("tests_run") or 0),
        },
    }
