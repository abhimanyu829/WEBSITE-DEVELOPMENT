from __future__ import annotations

import json
import re
import time

from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.observability.metrics import VERIFICATION_CHECKS
from studio_engine.sandbox.providers.base import validate_static_project


async def tool_build_project(runtime: ToolRuntime) -> dict:
    started = time.perf_counter()
    try:
        if runtime.sandbox_manager is not None and runtime.binding is not None:
            result, binding, recovered = await runtime.sandbox_manager.with_recovery(
                workspace_id=runtime.workspace_id,
                org_id=runtime.org_id,
                project_id=runtime.project_id,
                canonical_files=dict(runtime.original_files or runtime.files),
                operation=lambda current_binding, _recovered: runtime.sandbox_manager.provider.build(current_binding.provider_sandbox_id, runtime.files, org_id=runtime.org_id, project_id=runtime.project_id),
            )
            runtime.binding = binding
            runtime.sandbox_id = binding.provider_sandbox_id
        else:
            result = validate_static_project(runtime.files)
            recovered = False
    except Exception as exc:
        if type(exc).__name__ == "SandboxUnavailableError":
            return {"ok": False, "success": False, "error_code": getattr(exc, "code", "SANDBOX_UNAVAILABLE"), "error": str(exc), "build_time_ms": int((time.perf_counter() - started) * 1000), "errors": [str(exc)], "warnings": [], "output_excerpt": ""}
        raise
    runtime.build_log = result.log
    runtime.build_issues = list(result.issues)
    VERIFICATION_CHECKS.labels(check="build", result="pass" if result.ok else "fail").inc()
    return {
        "ok": True,
        "success": bool(result.ok),
        "build_time_ms": int((time.perf_counter() - started) * 1000),
        "errors": list(result.issues),
        "warnings": [],
        "output_excerpt": result.log[:2000],
        "log": result.log,
        "recovered": recovered,
    }


def _detect_test_framework(files: dict[str, str]) -> str:
    package_raw = files.get("package.json")
    if package_raw:
        try:
            package = json.loads(package_raw)
            deps = {**(package.get("dependencies") or {}), **(package.get("devDependencies") or {})}
            if "vitest" in deps or "vitest.config" in " ".join(files):
                return "vitest"
            if "jest" in deps:
                return "jest"
        except Exception:
            pass
    if any(path.endswith(("test_*.py", "*_test.py")) or "pytest" in content for path, content in files.items() if path.endswith(".py")):
        return "pytest"
    if any("test" in path.lower() and path.endswith((".js", ".ts", ".tsx", ".jsx", ".mjs")) for path in files):
        return "node"
    return "none"


async def tool_run_tests(runtime: ToolRuntime, suite: str | None = None) -> dict:
    started = time.perf_counter()
    framework = _detect_test_framework(runtime.files)
    if framework == "none":
        # Static projects: run smoke tests against the artifact.
        index = runtime.files.get("index.html")
        issues: list[str] = []
        if index:
            lowered = index.lower()
            if "<html" not in lowered or "</html>" not in lowered:
                issues.append("Invalid HTML document")
            if "<h1" not in lowered:
                issues.append("Missing h1 heading")
        smoke = [{"name": "artifact-valid", "passed": not issues, "detail": "; ".join(issues) or "ok"}]
        passed = 1 if not issues else 0
        failed = 0 if not issues else 1
        VERIFICATION_CHECKS.labels(check="tests", result="pass" if failed == 0 else "fail").inc()
        return {"ok": True, "success": failed == 0, "tests_run": len(smoke), "tests_passed": passed, "tests_failed": failed, "skipped": 0, "failures": [{"test_name": "artifact", "error": "; ".join(issues), "stack_excerpt": ""}] if issues else [], "duration_ms": int((time.perf_counter() - started) * 1000), "framework": "smoke", "smoke_tests": smoke}
    if runtime.sandbox_manager is not None and runtime.binding is not None:
        node_tests = [p for p in runtime.files if p.startswith("tests/") and p.endswith((".test.mjs", ".test.js"))]
        if node_tests and framework in ("vitest", "jest", "node"):
            command = ["node", "--test", *node_tests[:10]]
        else:
            command = ["npm", "test"] if framework in ("vitest", "jest", "node") else ["pytest", "-q"]
        try:
            await runtime.sandbox_manager.provider.sync_files(runtime.binding.provider_sandbox_id, runtime.files, org_id=runtime.org_id, project_id=runtime.project_id)
            result = await runtime.sandbox_manager.provider.run_command(runtime.binding.provider_sandbox_id, command, cwd="/workspace", timeout_seconds=60)
            success = result.exit_code == 0
            VERIFICATION_CHECKS.labels(check="tests", result="pass" if success else "fail").inc()
            return {"ok": True, "success": success, "tests_run": 1, "tests_passed": 1 if success else 0, "tests_failed": 0 if success else 1, "output": result.stdout[:2000], "failures": [] if success else [{"test_name": "suite", "error": result.stderr[:500] or result.stdout[:500], "stack_excerpt": result.stderr[:800]}], "duration_ms": int((time.perf_counter() - started) * 1000), "framework": "node:test" if node_tests else framework}
        except Exception as exc:
            return {"ok": False, "success": False, "tests_run": 0, "tests_passed": 0, "tests_failed": 0, "failures": [{"test_name": "runner", "error": str(exc), "stack_excerpt": ""}], "duration_ms": int((time.perf_counter() - started) * 1000), "framework": framework}
    return {"ok": True, "success": True, "tests_run": 0, "tests_passed": 0, "tests_failed": 0, "skipped": 0, "failures": [], "duration_ms": int((time.perf_counter() - started) * 1000), "framework": framework, "note": "Tests detected but no live sandbox attached; build verification remains authoritative."}


def tool_get_build_logs(runtime: ToolRuntime) -> dict:
    return {"ok": True, "lines": runtime.build_log.splitlines()[-200:], "issues": list(runtime.build_issues)}
