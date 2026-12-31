import json
import uuid
from urllib.parse import urlparse, parse_qs

import pytest
from fastapi.testclient import TestClient

from studio_engine.api.deps import sign_service_jwt
from studio_engine.main import app


def forma_files(include_big_assets: bool = True):
    html = (
        '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Forma 3 Remix</title>\n'
        '<style>:root{--bg:#ffffff;--ink:#111111}body{margin:0;background:var(--bg);color:var(--ink)}.card{background:#ffffff}section{padding:24px}header{background:#f5f5f5}</style></head>\n'
        '<body><header><a class="brand" href="#">Forma</a><nav><a href="#about">About</a><button>Menu</button></nav></header>\n'
        '<main><section id="hero" class="card"><h1>Forma studio</h1><p>Forma builds calm brands.</p></section></main>\n'
        '<footer>© 2026 Forma</footer></body></html>'
    )
    site = json.dumps({"framework": "static", "template": "forma-3", "brand": "forma", "theme": {"bg": "#ffffff", "background": "#ffffff"}, "version": 3}, indent=2)
    files = {"index.html": html, "site.json": site}
    count = 13
    for index in range(1, count + 1):
        prefix = 'const brand = "forma"; export const label = "Forma studio";\n' if index <= 2 else f"export const data{index} = {index};\n"
        files[f"assets/js/chunk-{index:02d}.mjs"] = prefix + ("/*" + ("x" * 32000) + "*/") if include_big_assets else prefix
    return files


def auth_headers(org_id: str, project_id: str, *, admin: bool = False, user_id: str | None = None, expires: int = 300):
    token = sign_service_jwt({"org_id": org_id, "user_id": user_id or f"user-{org_id}", "project_id": project_id, "session_id": f"sess-{project_id}", "is_admin": admin}, ttl_seconds=expires)
    return {"Authorization": f"Bearer {token}"}


def parse_sse(response) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    event_name = None
    for line in response.iter_lines():
        if isinstance(line, bytes):
            line = line.decode("utf-8")
        if line.startswith("event:"):
            event_name = line[6:].strip()
        elif line.startswith("data:"):
            payload = json.loads(line[5:].strip())
            events.append((event_name or "message", payload))
    return events


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as test_client:
        yield test_client


def test_health_readiness_metrics_and_profiles(client):
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    ready = client.get("/api/v1/health/ready")
    assert ready.status_code == 200
    body = ready.json()
    assert body["status"] == "ready"
    assert body["checks"]["database"]["status"] == "ok"
    assert body["checks"]["sandbox"]["status"] == "ok"
    headers = auth_headers("org-profiles", "proj-profiles")
    profiles = client.get("/api/v1/internal/profiles", headers=headers)
    assert profiles.status_code == 200
    keys = {item["profile_key"] for item in profiles.json()["profiles"]}
    assert {"chat", "coding", "reasoning", "fast", "classifier", "embedding", "rerank"}.issubset(keys)
    metrics = client.get("/api/v1/metrics")
    assert metrics.status_code == 200
    assert "studio_agent_task_duration_seconds" in metrics.text
    assert "studio_llm_tokens_total" in metrics.text


def test_auth_rejects_missing_tampered_and_expired_jwt(client):
    assert client.get("/api/v1/workspace/proj-x").status_code == 401
    tampered = auth_headers("org", "proj-x")
    tampered["Authorization"] = tampered["Authorization"][:-4] + "xxxx"
    assert client.get("/api/v1/workspace/proj-x", headers=tampered).status_code == 401
    expired = auth_headers("org", "proj-x", expires=-10)
    assert client.get("/api/v1/workspace/proj-x", headers=expired).status_code == 401
    # Project-bound token cannot access another project.
    cross = client.get("/api/v1/files/proj-other", headers=auth_headers("org", "proj-x"))
    assert cross.status_code == 403


def test_template_indexing_endpoint_admin_and_status(client):
    files = {"index.html": "<html><head><title>T</title></head><body><h1>Hello</h1></body></html>", "src/app.tsx": "export function App(){return <div>Hello</div>}\n", "README.md": "# Docs"}
    template_id = f"tmpl-{uuid.uuid4().hex[:8]}"
    non_admin = client.post(f"/api/v1/templates/{template_id}/index", json={"version": 1, "files": files}, headers=auth_headers("org-a", "proj-a", admin=False))
    assert non_admin.status_code == 403
    admin = client.post(f"/api/v1/templates/{template_id}/index", json={"version": 1, "files": files}, headers=auth_headers("org-a", "proj-a", admin=True))
    assert admin.status_code == 200
    body = admin.json()
    assert body["file_count"] == 3 and body["indexing_coverage"] == 100.0 and body["chunk_count"] >= 3 and body["symbol_count"] >= 1
    status = client.get(f"/api/v1/templates/{template_id}/index/status", headers=auth_headers("org-a", "proj-a"))
    assert status.status_code == 200
    versions = status.json()["versions"]
    assert versions[0]["status"] == "ready" and versions[0]["indexing_coverage"] == 100.0 and len(versions[0]["files"]) == 3


def test_workspace_files_preview_terminal_and_tenant_boundaries(client):
    project_id = f"proj-api-{uuid.uuid4().hex[:8]}"
    files = forma_files(include_big_assets=False)
    headers = auth_headers("org-api", project_id)
    sync = client.post(f"/api/v1/workspace/{project_id}/sync", json={"files": files}, headers=headers)
    assert sync.status_code == 200 and sync.json()["files_synced"] == 15
    workspace = client.get(f"/api/v1/workspace/{project_id}", headers=headers)
    assert workspace.status_code == 200
    assert workspace.json()["workspace"]["file_count"] == 15
    health = client.get(f"/api/v1/workspace/{project_id}/health", headers=headers)
    assert health.status_code == 200
    assert health.json()["sandbox"]["status"] == "ready"
    listed = client.get(f"/api/v1/files/{project_id}", headers=headers)
    assert listed.status_code == 200
    assert listed.json()["count"] == 15
    assert all("content" not in entry for entry in listed.json()["files"])
    read = client.get(f"/api/v1/files/{project_id}/index.html", headers=headers)
    assert read.status_code == 200 and "Forma studio" in read.json()["content"]
    secret = client.get(f"/api/v1/files/{project_id}/.env", headers=headers)
    assert secret.status_code == 403
    # Cross-tenant token/project mismatch.
    other_org = auth_headers("org-other", project_id)
    assert client.get(f"/api/v1/files/{project_id}", headers=other_org).status_code == 403
    preview = client.post(f"/api/v1/preview/{project_id}/session", json={"viewport": "mobile"}, headers=headers)
    assert preview.status_code == 200
    preview_url = preview.json()["url"]
    parsed = urlparse(preview_url)
    token = parse_qs(parsed.query)["token"][0]
    render = client.get(f"/api/v1/preview/{project_id}/render?token={token}")
    assert render.status_code == 200 and "Forma studio" in render.text
    assert "sandbox" in render.headers.get("content-security-policy", "")
    assert client.get(f"/api/v1/preview/{project_id}/render?token=bad.token").status_code == 401
    refresh = client.post(f"/api/v1/preview/{project_id}/refresh", headers=headers)
    assert refresh.status_code == 200 and refresh.json()["version_confirmed"] is True
    # Terminal allowlist + SSRF + chaining blocks.
    allowed = client.post(f"/api/v1/terminal/{project_id}/run", json={"command": "npm --version"}, headers=headers)
    assert allowed.status_code == 200
    for command in ("npm run build && rm -rf /", "curl http://169.254.169.254/latest/meta-data", "sh -c id", "rm -rf /"):
        denied = client.post(f"/api/v1/terminal/{project_id}/run", json={"command": command}, headers=headers)
        assert denied.status_code == 403


def test_screenshot_scenario_build_color_chat_explain_about_debug(client):
    org_id = f"org-e2e-{uuid.uuid4().hex[:6]}"
    project_id = f"proj-e2e-{uuid.uuid4().hex[:8]}"
    headers = auth_headers(org_id, project_id)
    files = forma_files(include_big_assets=True)
    total_bytes = sum(len(value.encode("utf-8")) for value in files.values())
    assert len(files) == 15 and total_bytes > 400_000

    # 1. Rename forma -> abhibhi via auto mode (BUILD).
    with client.stream("POST", "/api/v1/agent/task", headers=headers, json={"project_id": project_id, "message": "Make changes the name of foma to other abhibhi", "files": files, "mode": "auto", "edits_remaining": 19}) as response:
        assert response.status_code == 200
        events = parse_sse(response)
    names = [name for name, _ in events]
    assert "stage_progress" in names and "result" in names and "done" in names
    result = next(payload for name, payload in events if name == "result")
    assert result["status"] == "completed", result.get("summary")
    assert result["mode"] == "build"
    assert result["files_changed"]
    assert "index.html" in result["files_changed"]
    assert "site.json" in result["files_changed"]
    assert "Renamed forma to abhibhi" in result["summary"]
    assert result["edits_remaining"] == 19
    verification = result["verification"]
    assert verification["ok"] is True
    assert verification["buildOk"] is True
    assert verification["visionChecks"]["passed"] is True
    assert any(item["expected"] == "abhibhi" and item["passed"] for item in verification["domChecks"]["expectedTexts"])
    assert all(item["passed"] for item in verification["domChecks"]["forbiddenTexts"])
    summary_text = json.dumps(result)
    assert "<!doctype" not in summary_text and "<html" not in summary_text and "Forma builds calm brands" not in summary_text
    assert "sandbox service returned 404" not in summary_text.lower()

    # Workspace updated with new brand and title.
    read = client.get(f"/api/v1/files/{project_id}/site.json", headers=headers).json()
    assert "abhibhi" in read["content"].lower()
    assert "froma" not in read["content"].lower()

    # 2. White background -> black (BUILD + pixel check).
    with client.stream("POST", "/api/v1/agent/task", headers=headers, json={"project_id": project_id, "message": "CHANGE THIS COLOR OF THE WHITE BACKGROUND INTO THE BLACK ONE", "mode": "auto", "edits_remaining": 18}) as response:
        events = parse_sse(response)
    color_result = next(payload for name, payload in events if name == "result")
    assert color_result["status"] == "completed", color_result.get("summary")
    assert color_result["mode"] == "build"
    assert color_result["verification"]["checks"]["pixel_check"] == "passed"
    assert color_result["verification"]["domChecks"]["background"]["meanLuminance"] < 40
    assert color_result["edits_remaining"] == 18
    assert "pixel check" in color_result["summary"]
    updated_html = client.get(f"/api/v1/files/{project_id}/index.html", headers=headers).json()["content"]
    assert "#000000" in updated_html.lower() or "black" in updated_html.lower()

    # 3. Make header black (BUILD + header pixel check).
    with client.stream("POST", "/api/v1/agent/task", headers=headers, json={"project_id": project_id, "message": "Make the header black", "mode": "build", "edits_remaining": 17}) as response:
        events = parse_sse(response)
    header_result = next(payload for name, payload in events if name == "result")
    assert header_result["status"] == "completed", header_result.get("summary")
    assert header_result["verification"]["checks"]["pixel_check"] == "passed"
    assert header_result["verification"]["visionChecks"]["pixelSamples"][0]["luminance"] < 40

    # 4. Chat "Hi" must not edit files.
    before = client.get(f"/api/v1/files/{project_id}/index.html", headers=headers).json()["content"]
    with client.stream("POST", "/api/v1/chat", headers=headers, json={"project_id": project_id, "message": "Hi", "mode": "auto"}) as response:
        events = parse_sse(response)
    chat_text = "".join(payload["text"] for name, payload in events if name == "token")
    chat_result = next(payload for name, payload in events if name == "result")
    assert chat_result["mode"] == "chat" and chat_result["status"] == "completed"
    assert chat_result["files_changed"] == []
    assert "ready to help" in chat_text.lower()
    assert client.get(f"/api/v1/files/{project_id}/index.html", headers=headers).json()["content"] == before

    # 5. Explain after build references previous work and makes no edits.
    with client.stream("POST", "/api/v1/agent/task", headers=headers, json={"project_id": project_id, "message": "Why did you use that approach?", "mode": "auto", "history": [{"mode": "build"}]}) as response:
        events = parse_sse(response)
    explain_result = next(payload for name, payload in events if name == "result")
    assert explain_result["mode"] == "explain" and explain_result["status"] == "completed"
    assert explain_result["files_changed"] == []
    assert "no files were changed" in explain_result["summary"].lower()

    # 6. Add About section.
    with client.stream("POST", "/api/v1/agent/task", headers=headers, json={"project_id": project_id, "message": "Add an About section", "mode": "auto"}) as response:
        events = parse_sse(response)
    about_result = next(payload for name, payload in events if name == "result")
    assert about_result["status"] == "completed"
    assert about_result["verification"]["domChecks"]["aboutPresent"] is True
    assert "about" in client.get(f"/api/v1/files/{project_id}/index.html", headers=headers).json()["content"].lower()

    # 7. Header button not working -> DEBUG + click verification.
    with client.stream("POST", "/api/v1/agent/task", headers=headers, json={"project_id": project_id, "message": "The header button is not working", "mode": "auto"}) as response:
        events = parse_sse(response)
    debug_result = next(payload for name, payload in events if name == "result")
    assert debug_result["mode"] == "debug"
    assert debug_result["status"] == "completed", debug_result.get("summary")
    assert debug_result["verification"]["checks"]["click_check"] == "passed"

    # Task status, verification, feedback endpoints.
    run_id = result["run_id"]
    status = client.get(f"/api/v1/agent/task/{run_id}", headers=headers)
    assert status.status_code == 200 and status.json()["status"] == "succeeded"
    verification = client.get(f"/api/v1/agent/task/{run_id}/verification", headers=headers)
    assert verification.status_code == 200 and verification.json()["verification"]["ok"] is True
    feedback = client.post(f"/api/v1/agent/task/{run_id}/feedback", headers=headers, json={"rating": "good", "comment": "Great edit"})
    assert feedback.status_code == 200 and feedback.json()["rating"] == "good"

    # Metrics populated for sample task.
    metrics = client.get("/api/v1/metrics").text
    assert "studio_agent_task_duration_seconds" in metrics
    assert "studio_retrieval_duration_seconds" in metrics
    assert "studio_verification_checks_total" in metrics
