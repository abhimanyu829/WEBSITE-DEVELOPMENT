from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4

from fastapi.testclient import TestClient

from studio_engine.agent.autocomplete import build_large_file_windows, extract_workspace_symbols, local_autocomplete
from studio_engine.agent.local_verifier import detect_verifier_runtime, verify_with_best_runtime
from studio_engine.agent.repair_loop import run_auto_repair_cycle
from studio_engine.agent.template_integrator import detect_template_kind, integrate_fullstack_into_template
from studio_engine.api.deps import sign_service_jwt
from studio_engine.llm.gateway import LlmGateway
from studio_engine.main import app


def _setup(client: TestClient, files: dict[str, str]):
    project = f"e2e20-{uuid4().hex[:10]}"
    org = f"org-{uuid4().hex[:8]}"
    user = f"usr-{uuid4().hex[:8]}"
    token = sign_service_jwt({"org_id": org, "project_id": project, "user_id": user, "session_id": f"s-{project}"}, ttl_seconds=300)
    headers = {"Authorization": f"Bearer {token}"}
    r = client.post(f"/api/v1/workspace/{project}/sync", headers=headers, json={"files": files})
    assert r.status_code == 200, r.text
    return project, headers


# 01. Static HTML rename via Smart Compose
def test_s01_static_html_smart_compose_rename():
    files = {"index.html": "<html><title>Forma</title><body><h1>Forma</h1></body></html>", "site.json": '{"brand":"forma"}'}
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post("/api/v1/agent/compose/smart", headers=headers, json={"project_id": project, "prompt": "Rename Forma to Atlas"})
        assert res.status_code == 200
        body = res.json()
        assert body["iframe_used"] is False
        assert {f["path"] for f in body["files"]} == {"index.html", "site.json"}
        assert all(f["hunk_count"] >= 1 for f in body["files"])


# 02. Framer static export multi-file hydration rename
def test_s02_framer_export_multifile_rename():
    files = {
        "index.html": '<html><head></head><body data-framer-generated-page="1"><h1>Lead Well</h1></body></html>',
        "assets/js/main.mjs": 'export const brand = "Lead Well";',
    }
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post("/api/v1/agent/compose/smart", headers=headers, json={"project_id": project, "prompt": 'Rename "Lead Well" to "AbhibhiDev"'})
        assert res.status_code == 200
        body = res.json()
        assert body["template_kind"] == "framer-static"


# 03. HTML theme color change via Smart Compose
def test_s03_html_theme_color_change():
    files = {"index.html": "<html><head></head><body><h1>Studio</h1></body></html>"}
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post("/api/v1/agent/compose/smart", headers=headers, json={"project_id": project, "prompt": "Change background color to #0b1220"})
        assert res.status_code == 200
        body = res.json()
        assert any("#0b1220" in f["diff"] for f in body["files"])


# 04. Vite/React template integration preserves existing files & zero iframe
def test_s04_vite_react_template_integration():
    files = {
        "package.json": json.dumps({"name": "my-vite", "dependencies": {"react": "^19.0.0", "vite": "^6.0.0"}}),
        "index.html": "<html><body><div id='root'></div></body></html>",
        "src/App.tsx": "export function App() { return <main><h1>My Vite App</h1></main>; }",
        "src/styles.css": ":root { --accent: #10b981; } body { margin: 0; }",
    }
    result = integrate_fullstack_into_template(files, "My Vite SaaS")
    assert result["kind"] == "vite-react"
    assert result["iframe_used"] is False
    changes = result["changes"]
    assert "src/App.tsx" not in changes  # preserved!
    assert "src/lib/studio-api-client.ts" in changes
    assert "src/components/StudioAuthPanel.tsx" in changes
    assert "zod" in json.loads(changes["package.json"])["dependencies"]


# 05. Next.js App Router template preserves existing page/layout/config
def test_s05_nextjs_template_additive_integration():
    files = {
        "package.json": json.dumps({"name": "my-next", "dependencies": {"next": "^15.0.0", "react": "^19.0.0"}}),
        "next.config.ts": "export default { reactStrictMode: true };",
        "src/app/layout.tsx": "export default function Layout({ children }: any) { return <html><body>{children}</body></html>; }",
        "src/app/page.tsx": "export default function Home() { return <h1>Original Home</h1>; }",
    }
    result = integrate_fullstack_into_template(files, "My Next SaaS")
    assert result["kind"] == "nextjs-app"
    assert result["iframe_used"] is False
    changes = result["changes"]
    for protected in ("src/app/page.tsx", "src/app/layout.tsx", "next.config.ts"):
        assert protected not in changes
    assert "src/app/api/auth/login/route.ts" in changes
    assert "src/app/dashboard/page.tsx" in changes
    assert "src/components/StudioAuthBar.tsx" in changes


# 06. Static HTML -> full-stack Next.js direct integration (ZERO iframe wrapper!)
def test_s06_static_html_direct_integration_no_iframe():
    files = {
        "index.html": '<html><head><title>Calm Studio</title><style>:root{--bg:#0b1220;--accent:#10b981;}body{background:var(--bg);}</style></head><body><section><h1>Calm Studio</h1><p>Original design</p></section><script>alert(1)</script></body></html>',
        "assets/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    }
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post(
            "/api/v1/agent/compose/integrate-template",
            headers=headers,
            json={"project_id": project, "prompt": 'Build full-stack app named "Calm App" with auth and dashboard'},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["iframe_used"] is False
        assert body["strategy"] == "direct-ssr-nextjs-integration"
        paths = {f["path"] for f in body["files"]}
        assert "src/app/page.tsx" in paths
        assert "src/lib/template-markup.ts" in paths
        assert "public/assets/logo.svg" in paths
        page_diff = next(f["diff"] for f in body["files"] if f["path"] == "src/app/page.tsx")
        assert "<iframe" not in page_diff.lower()
        markup_diff = next(f["diff"] for f in body["files"] if f["path"] == "src/lib/template-markup.ts")
        assert "Calm Studio" in markup_diff
        assert "alert(1)" not in markup_diff


# 07. Verifier runtime status reports honestly
def test_s07_verifier_status_honest():
    with TestClient(app) as client:
        _, headers = _setup(client, {"index.html": "<html></html>"})
        res = client.get("/api/v1/agent/verifier/status", headers=headers)
        assert res.status_code == 200
        info = res.json()
        assert info["runtime"] in ("docker", "local-isolated", "static-only")


# 08. Real local TypeScript compiler catches genuine TS2322
def test_s08_real_tsc_catches_type_error():
    info = detect_verifier_runtime()
    if info["runtime"] != "local-isolated" or not info.get("tsc"):
        return
    files = {
        "tsconfig.json": json.dumps({"compilerOptions": {"strict": True, "noEmit": True, "types": []}}),
        "src/broken.ts": 'export const count: number = "not-a-number";\n',
    }
    checks = verify_with_best_runtime(files)
    assert checks["typescript"]["status"] == "fail"
    assert checks["typescript"]["errors"][0]["code"] == "TS2322"


# 09. Real node:test executes generated full-stack auth/security test suite
def test_s09_real_generated_auth_security_tests_pass():
    info = detect_verifier_runtime()
    if info["runtime"] != "local-isolated" or not info.get("node"):
        return
    integrated = integrate_fullstack_into_template(
        {"index.html": "<html><body><h1>Test App</h1></body></html>"},
        "Test App",
    )
    checks = verify_with_best_runtime(integrated["changes"])
    assert checks["syntax"]["status"] == "pass"
    assert checks["tests"]["status"] == "pass", checks["tests"]


# 10. Large-file autocomplete (250KB+ file) uses bounded windows & works
def test_s10_large_file_autocomplete():
    filler = "\n".join(f"export const item{i} = {i};" for i in range(6000))
    source = filler + "\nexport function fetchWorkspaceSnapshot(id: string) { return id; }\n"
    assert len(source) > 120_000
    windows = build_large_file_windows(source, "export function fetchWork", "")
    assert len(windows["prefix"]) <= 6000
    hit = local_autocomplete(source, "export function fetchWork", "", [])
    assert hit is not None and hit["completion"] == "spaceSnapshot(id: string) { return id; }"


# 11. Cross-file symbol autocomplete via API
def test_s11_cross_file_symbol_autocomplete():
    files = {
        "src/auth.ts": "export function validateSessionToken(raw: string) { return raw.length > 10; }\n",
        "src/page.ts": "const x = validateSes\n",
    }
    symbols = extract_workspace_symbols(files, "src/page.ts")
    assert any("validateSessionToken" in s for s in symbols)
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post(
            "/api/v1/agent/complete/context",
            headers=headers,
            json={"project_id": project, "file_path": "src/page.ts", "prefix": "const x = validateSes", "suffix": ""},
        )
        assert res.status_code == 200
        assert res.json()["completion"] == "sionToken"


# 12. Autocomplete refuses secrets
def test_s12_autocomplete_blocks_secrets():
    files = {"src/config.ts": 'export const key = "sk_live_1234567890abcdef";\n'}
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post(
            "/api/v1/agent/complete/context",
            headers=headers,
            json={"project_id": project, "file_path": "src/config.ts", "prefix": "export const k", "suffix": ""},
        )
        assert res.status_code == 200
        assert res.json()["completion"] == ""


# 13. Visual dynamic edit updates EXISTING inline style on HTML button
def test_s13_visual_dynamic_updates_existing_style():
    files = {"index.html": '<html><body><button style="color: white; background-color: #111111">Start</button></body></html>'}
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post(
            "/api/v1/agent/visual-edit/dynamic",
            headers=headers,
            json={"project_id": project, "tag": "button", "text": "Start", "prompt": "make background emerald", "use_llm": False},
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["strategy"] == "dynamic-ast-patch"
        assert "#10b981" in body["files"][0]["diff"]


# 14. Visual dynamic edit updates dynamic JSX component with className
def test_s14_visual_dynamic_jsx_component():
    files = {"src/Hero.tsx": 'export function Hero({ cta }: { cta: string }) {\n  return <button className="px-4 py-2">{cta}</button>;\n}\n'}
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post(
            "/api/v1/agent/visual-edit/dynamic",
            headers=headers,
            json={"project_id": project, "tag": "button", "text": "{cta}", "prompt": "className add bg-emerald-500", "source_ref": "src/Hero.tsx:2", "use_llm": False},
        )
        assert res.status_code == 200, res.text
        assert "bg-emerald-500" in res.json()["files"][0]["diff"]


# 15. Visual dynamic edit rejects ambiguous duplicate element without source_ref
def test_s15_visual_dynamic_rejects_ambiguous():
    files = {
        "src/A.tsx": "export const A = () => <button>Buy</button>;",
        "src/B.tsx": "export const B = () => <button>Buy</button>;",
    }
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post(
            "/api/v1/agent/visual-edit/dynamic",
            headers=headers,
            json={"project_id": project, "tag": "button", "text": "Buy", "prompt": "make it emerald", "use_llm": False},
        )
        assert res.status_code == 422


# 16. Hunk-level diff inspect & partial hunk apply leaves unselected hunk untouched
def test_s16_hunk_level_inspect_and_partial_apply():
    middle = "".join(f"<p>row {i}</p>\n" for i in range(12))
    files = {"index.html": f"<html><body><h1>Forma</h1>\n{middle}<footer>Forma</footer></body></html>"}
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post("/api/v1/agent/compose/smart", headers=headers, json={"project_id": project, "prompt": "Rename Forma to Atlas"})
        assert res.status_code == 200
        plan_id = res.json()["plan_id"]
        inspected = client.post(f"/api/v1/agent/compose/{plan_id}/inspect", headers=headers)
        assert inspected.status_code == 200
        hunks = inspected.json()["files"][0]["hunks"]
        assert len(hunks) == 2
        applied = client.post(
            f"/api/v1/agent/compose/{plan_id}/apply",
            headers=headers,
            json={"selected_files": ["index.html"], "selected_hunks": {"index.html": [1]}},
        )
        assert applied.status_code == 200
        content = applied.json()["contents"]["index.html"]
        assert "<h1>Forma</h1>" in content  # hunk 0 rejected!
        assert "<footer>Atlas</footer>" in content  # hunk 1 accepted!


# 17. Smart Compose returns template_kind & memory_used metadata cleanly
def test_s17_smart_compose_memory_and_history():
    files = {"index.html": "<html><body><h1>Forma</h1></body></html>"}
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post(
            "/api/v1/agent/compose/smart",
            headers=headers,
            json={
                "project_id": project,
                "prompt": "Rename Forma to Nova",
                "history": [{"role": "user", "content": "Keep semantic HTML and avoid inline hacks."}],
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["memory_used"] is True
        assert body["template_kind"] == "static-html"


# 18. Security gate blocks unsafe code in auto-repair cycle
def test_s18_repair_cycle_blocks_security_findings():
    report = asyncio.run(
        run_auto_repair_cycle(
            None,
            workspace_id=None,
            original_files={"app.js": "const a = 1;"},
            candidate_files={"app.js": "const a = eval(userInput);"},
            changed_paths=["app.js"],
            max_attempts=1,
        )
    )
    assert report["status"] == "blocked_security"
    assert report["security"]


# 19. Missing target honesty — never fabricates edits
def test_s19_missing_target_honesty():
    files = {"index.html": "<html><body><h1>Lead Well</h1></body></html>"}
    with TestClient(app) as client:
        project, headers = _setup(client, files)
        res = client.post(
            "/api/v1/agent/compose/smart",
            headers=headers,
            json={"project_id": project, "prompt": "Rename QuantumBillingWidget to MegaInvoicePanel"},
        )
        assert res.status_code == 200
        assert res.json()["files"] == []


# 20. Auto-repair cycle fixes a real TS2322 compiler error using LLM
def test_s20_auto_repair_cycle_fixes_real_ts_error(monkeypatch):
    info = detect_verifier_runtime()
    if info["runtime"] != "local-isolated" or not info.get("tsc"):
        return

    async def fake_fix(*args, **kwargs):
        return SimpleNamespace(text='{"search": "count: number", "replace": "count: string"}')

    monkeypatch.setattr(LlmGateway, "generate", fake_fix)
    files = {
        "tsconfig.json": json.dumps({"compilerOptions": {"strict": True, "noEmit": True, "types": []}}),
        "src/app.ts": 'export const count: number = "hello";\n',
    }
    report = asyncio.run(
        run_auto_repair_cycle(
            object(),  # type: ignore[arg-type]
            workspace_id="ws-repair",
            original_files=files,
            candidate_files=files,
            changed_paths=["src/app.ts"],
            max_attempts=2,
        )
    )
    assert report["status"] == "repaired", report
    assert report["attempts"] == 1
    assert report["checks"]["typescript"]["status"] == "pass"
    assert 'count: string = "hello"' in report["files"]["src/app.ts"]

