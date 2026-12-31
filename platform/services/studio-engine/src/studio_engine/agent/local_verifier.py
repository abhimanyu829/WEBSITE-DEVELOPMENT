from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from studio_engine.agent import safe_apply as tx
from studio_engine.config import get_settings


def _find_local_tsc() -> Path | None:
    """Locate repo-installed TypeScript compiler without executing npm downloads."""
    here = Path(__file__).resolve()
    candidates = [
        here.parents[5] / "apps" / "web" / "node_modules" / "typescript" / "bin" / "tsc",
        here.parents[5] / "node_modules" / "typescript" / "bin" / "tsc",
        here.parents[6] / "node_modules" / "typescript" / "bin" / "tsc",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _minimal_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    env = {
        "PATH": os.environ.get("PATH", ""),
        "NODE_ENV": "test",
    }
    for key in ("SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "HOME"):
        value = os.environ.get(key)
        if value:
            env[key] = value
    if extra:
        env.update(extra)
    return env


def detect_verifier_runtime() -> dict[str, Any]:
    """Honestly report which isolated verification runtime is currently available."""
    docker = shutil.which("docker")
    if docker:
        try:
            info = subprocess.run(
                [docker, "image", "inspect", "studio-verifier:local"],
                shell=False,
                capture_output=True,
                timeout=5,
                check=False,
            )
            if info.returncode == 0:
                return {"runtime": "docker", "available": True, "docker": True, "node": bool(shutil.which("node")), "tsc": _find_local_tsc() is not None}
        except (OSError, subprocess.SubprocessError):
            pass
    allow_local = os.environ.get("STUDIO_ENGINE_ALLOW_LOCAL_VERIFIER", "").lower() in ("1", "true", "yes") or get_settings().environment in ("development", "test", "local")
    node = shutil.which("node")
    tsc = _find_local_tsc()
    if allow_local and node:
        return {"runtime": "local-isolated", "available": True, "docker": False, "node": True, "tsc": tsc is not None, "tsc_path": str(tsc) if tsc else None}
    return {"runtime": "static-only", "available": False, "docker": False, "node": bool(node), "tsc": tsc is not None}


def _parse_errors(output: str, files: dict[str, str], check: str) -> dict[str, Any]:
    clean = re.sub(r"\x1b\[[0-9;]*m", "", output[-32000:]).replace("\\", "/")
    error: dict[str, Any] = {"message": f"{check} failed"}
    for match in re.finditer(r"(?m)^\s*(?:\./|/workspace/)?([^\r\n():]+?)(?:\(|:)(\d+)[,:](\d+)\)?(?::\s*(?:error )?(TS\d+))?\s*(.*)?$", clean):
        candidate_path = match.group(1).strip()
        if candidate_path in files:
            error.update(
                file=candidate_path,
                line=int(match.group(2)),
                col=int(match.group(3)),
                code=match.group(4) or f"{check.upper()}_FAILED",
                message=(match.group(5) or f"{check} error")[:240],
            )
            break
    else:
        tail = [line.strip() for line in clean.splitlines() if line.strip()][-3:]
        if tail:
            error["message"] = " | ".join(tail)[:300]
    return error


def _run_local_check(stage: Path, check: str, files: dict[str, str]) -> tuple[int, str]:
    node = shutil.which("node")
    if not node:
        return 125, "node unavailable"
    env = _minimal_env({"APP_DATA_DIR": ".data"})
    if check == "syntax_js":
        js_files = [p for p in files if p.endswith((".mjs", ".cjs", ".js")) and "assets/js/" not in p][:30]
        for rel in js_files:
            proc = subprocess.run([node, "--check", str(stage / rel)], cwd=stage, env=env, shell=False, capture_output=True, text=True, timeout=20, check=False)
            if proc.returncode != 0:
                return proc.returncode, f"{rel}\n{proc.stderr}\n{proc.stdout}"
        return 0, f"Checked {len(js_files)} JS/MJS file(s)"
    if check == "typescript":
        tsc = _find_local_tsc()
        if not tsc:
            return 125, "tsc unavailable"
        proc = subprocess.run([node, str(tsc), "--noEmit", "--pretty", "false"], cwd=stage, env=env, shell=False, capture_output=True, text=True, timeout=60, check=False)
        return proc.returncode, f"{proc.stdout}\n{proc.stderr}"
    if check == "tests":
        node_tests = sorted(p for p in files if p.startswith("tests/") and p.endswith((".test.mjs", ".test.js")))
        if not node_tests:
            return 125, "no node:test files"
        proc = subprocess.run([node, "--test", *node_tests[:12]], cwd=stage, env=env, shell=False, capture_output=True, text=True, timeout=60, check=False)
        return proc.returncode, f"{proc.stdout}\n{proc.stderr}"
    return 125, f"unsupported check {check}"


def verify_with_best_runtime(files: dict[str, str]) -> dict[str, Any]:
    """Run honest staged verification using Docker if present, else isolated local Node/tsc, else static checks."""
    runtime_info = detect_verifier_runtime()
    if runtime_info["runtime"] == "docker":
        checks = tx.verify(files)
        checks["_runtime"] = {"runtime": "docker", "authoritative": True}
        return checks

    checks: dict[str, Any] = {
        key: {"status": "skipped", "reason": "Earlier check failed"}
        for key in ("syntax", "typescript", "build", "tests")
    }
    checks["_runtime"] = {"runtime": runtime_info["runtime"], "authoritative": runtime_info["runtime"] == "local-isolated"}

    key = "syntax"
    path: str | None = None
    try:
        with tempfile.TemporaryDirectory(prefix="studio-verify-") as temp:
            stage = Path(temp)
            for path, text in files.items():
                tx.safe(path)
                if tx.contains_secret(text):
                    raise ValueError("Sensitive content detected")
                tx.atomic(tx.resolve_workspace_path(stage, path), text.encode("utf-8"))
                if path.endswith(".json"):
                    json.loads(text)
                if path.endswith((".html", ".htm")):
                    parser = HTMLParser()
                    parser.feed(text)
                    parser.close()
                    if re.search(r"<html\b", text, re.I) and "</html>" not in text.lower():
                        raise ValueError("Unclosed HTML document")
            path = "package.json"
            scripts = json.loads(files.get(path, "{}")).get("scripts", {})
            if not isinstance(scripts, dict):
                raise ValueError("Invalid package scripts")
            if runtime_info["runtime"] == "local-isolated":
                rc, out = _run_local_check(stage, "syntax_js", files)
                if rc not in (0, 125):
                    checks["syntax"] = {"status": "fail", "errors": [_parse_errors(out, files, "syntax")]}
                    return checks
            checks["syntax"] = {"status": "pass", "runtime": runtime_info["runtime"]}

            if "tsconfig.json" not in files:
                checks["typescript"] = {"status": "skipped", "reason": "No tsconfig.json"}
            elif runtime_info["runtime"] != "local-isolated" or not runtime_info.get("tsc"):
                checks["typescript"] = {"status": "skipped", "reason": "TypeScript compiler unavailable in local runtime"}
            elif "package.json" in files and json.loads(files["package.json"]).get("dependencies") and not (stage / "node_modules").exists():
                checks["typescript"] = {"status": "skipped", "reason": "External package.json dependencies require installed node_modules or Docker verifier"}
            else:
                key = "typescript"
                rc, out = _run_local_check(stage, "typescript", files)
                if rc == 0:
                    checks["typescript"] = {"status": "pass", "exit_code": 0, "runtime": "local-isolated"}
                else:
                    checks["typescript"] = {"status": "fail", "errors": [_parse_errors(out, files, "typescript")]}
                    return checks

            if "build" not in scripts:
                checks["build"] = {"status": "skipped", "reason": "No build script"}
            else:
                checks["build"] = {"status": "skipped", "reason": "Full framework build requires Docker verifier or installed node_modules"}

            node_tests = [p for p in files if p.startswith("tests/") and p.endswith((".test.mjs", ".test.js"))]
            if not node_tests:
                checks["tests"] = {"status": "skipped", "reason": "No executable node:test suite detected"}
            elif runtime_info["runtime"] != "local-isolated":
                checks["tests"] = {"status": "skipped", "reason": "Node runtime unavailable"}
            else:
                key = "tests"
                rc, out = _run_local_check(stage, "tests", files)
                if rc == 0:
                    checks["tests"] = {"status": "pass", "exit_code": 0, "runtime": "local-isolated", "output": out[-1200:]}
                else:
                    checks["tests"] = {"status": "fail", "errors": [_parse_errors(out, files, "tests")]}
                    return checks
    except (ValueError, OSError, AttributeError, subprocess.SubprocessError) as exc:
        error: dict[str, Any] = {"message": f"{key} check failed: {str(exc)[:200]}"}
        if key == "syntax" and path:
            error["file"] = path
            if getattr(exc, "lineno", None):
                error["line"] = exc.lineno
        checks[key] = {"status": "fail", "errors": [error]}
    return checks

