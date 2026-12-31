import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { expect, it, vi } from "vitest";

const identity = vi.hoisted(() => ({ orgId: "composer-org", userId: "composer-user", role: "owner", plan: "pro", isPlatformAdmin: false }));
vi.mock("@/lib/auth", () => ({ requireAuthContext: async () => identity }));

// Opt-in because this integration requires Chrome, Python and a local engine installation.
it.runIf(process.env.STUDIO_BROWSER_QA === "1")("applies one reviewed file and reloads the signed preview", async () => {
  const requireLocal = createRequire(import.meta.url);
  const { chromium } = requireLocal("@playwright/test") as typeof import("@playwright/test");
  const { buildSync } = requireLocal("esbuild");
  const temp = mkdtempSync(join(tmpdir(), "studio-review-"));
  const projectId = randomUUID();
  const { orgId, userId } = identity;
  const key = randomUUID();
  const engine = resolve("../../services/studio-engine/src");
  const child = spawn("python", ["-u", "-c", [
    "import socket, uvicorn, subprocess, os", "s=socket.socket()", "s.bind(('127.0.0.1',0))",
    // Only the fixed TypeScript fixture below uses this test-local runner.
    "from studio_engine.agent import safe_apply",
    "def compiler(stage, check):",
    "    assert check == 'typescript' and (stage / 'tsconfig.json').read_text() == '{}'",
    "    return subprocess.run([os.environ['QA_NODE'],os.environ['QA_TSC'],'--noEmit','--pretty','false'], cwd=stage, shell=False, capture_output=True, timeout=40)",
    "safe_apply.command = compiler",
    "print(s.getsockname()[1])", "uvicorn.Server(uvicorn.Config('studio_engine.main:app',access_log=False)).run(sockets=[s])",
  ].join("\n")], { cwd: temp, shell: false, stdio: ["ignore", "pipe", "ignore"], env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE,
    NODE_ENV: "test", APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
    QA_NODE: process.execPath, QA_TSC: requireLocal.resolve("typescript/bin/tsc"),
    TEMP: temp, TMP: temp, PYTHONPATH: engine, STUDIO_ENGINE_ENVIRONMENT: "test", STUDIO_ENGINE_JWT_SECRET: key,
    STUDIO_ENGINE_DATABASE_URL: "sqlite+aiosqlite:///./test.db", STUDIO_ENGINE_STORAGE_DIR: "./storage",
  } });
  let browser: import("@playwright/test").Browser | undefined;
  try {
    const port = await new Promise<number>((ok, fail) => {
      child.stdout.once("data", line => ok(Number(String(line).trim())));
      child.once("error", fail);
      child.once("exit", () => fail(new Error("Engine did not start")));
    });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) {
      if ((await fetch(base + "/api/v1/health").catch(() => null))?.ok) break;
      if (i === 99 || child.exitCode !== null) throw new Error("Engine not ready");
      await wait(250);
    }
    vi.stubEnv("LOCAL_DATA_FILE", join(temp, "store.json"));
    vi.stubEnv("ALLOW_DEMO_MODE", "true");
    for (const name of ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) vi.stubEnv(name, undefined);
    vi.stubEnv("STUDIO_ENGINE_URL", base);
    vi.stubEnv("STUDIO_ENGINE_JWT_SECRET", key);
    vi.stubEnv("PREVIEW_TOKEN_SECRET", randomUUID());
    const { getStore } = await import("@getlayers/db");
    const { studioEngineRequest } = await import("@/features/studio/engine-client");
    const { POST: compose } = await import("@/app/api/studio/agent/compose/route");
    const { POST: apply } = await import("@/app/api/studio/agent/compose/apply/route");
    const { POST: complete } = await import("@/app/api/studio/agent/complete/route");
    const { POST: diagnostic } = await import("@/app/api/studio/agent/diagnostic/route");
    const { GET: preview } = await import("@/app/preview/[projectId]/route");
    const { createSignedPreviewUrl } = await import("@/lib/preview-token");
    const db = getStore();
    const now = new Date().toISOString();
    await db.insertRow("organizations", { id: orgId, name: "Review", slug: orgId, plan: "pro", plan_status: "active", suspended_at: null, created_at: now, updated_at: now });
    await db.materializeEntitlements(orgId, "pro");
    await db.insertRow("projects", { id: projectId, org_id: orgId, slug: projectId, name: "Review", status: "draft", created_by: userId, archived_at: null, created_at: now, updated_at: now });
    const files = { "index.html": "<html><body><h1>Forma</h1></body></html>", "nav.html": "<html><nav>Forma</nav></html>" };
    for (const [path, content] of Object.entries(files)) await db.insertRow("project_files", { project_id: projectId, path, content, version: 1, updated_by: userId, updated_at: now, created_at: now });
    const sync = await studioEngineRequest(identity, { projectId, path: `/api/v1/workspace/${projectId}/sync`, method: "POST", body: { files } });
    const workspace = (await sync.json()).workspace_id;
    const signed = createSignedPreviewUrl(projectId, 120, identity).url;
    const bundle = buildSync({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import {createRoot} from 'react-dom/client';
      import {useState} from 'react';
      import {ComposerReview} from './src/components/studio/ComposerReview';
      import {InlineBuffer} from './src/components/studio/InlineBuffer';
      function Fixture(){const [v,set]=useState(0);return <><ComposerReview projectId="${projectId}" disabled={false} onApplied={()=>set(v+1)}/><iframe key={v} src={'/preview?v='+v}/><InlineBuffer projectId="${projectId}" path="label.ts" initial="" review={()=>{}}/></>}
      createRoot(document.querySelector('main')).render(<Fixture/>);` }, jsx: "automatic", bundle: true, write: false }).outputFiles[0].text;
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage();
    const statuses: number[] = [];
    await page.route("**/*", async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: "<main></main>" });
      let result: Response;
      if (path === "/preview") result = await preview(new Request(signed + '&inspect=1'), { params: Promise.resolve({ projectId }) });
      else if (path.endsWith('/complete') || path.endsWith('/diagnostic')) result = await (path.endsWith('/complete') ? complete : diagnostic)(new Request(req.url(), { method: "POST", headers: { "content-type": "application/json" }, body: req.postData() }));
      else if (path.startsWith("/api/studio/agent/compose")) result = await (path.endsWith("apply") ? apply : compose)(new Request(req.url(), { method: "POST", headers: { "content-type": "application/json" }, body: req.postData() }));
      else return route.abort();
      statuses.push(result.status);
      await route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
    });
    await page.goto("http://studio.test/");
    await page.addScriptTag({ content: bundle });
    const heading = page.frameLocator("iframe").locator("h1");
    await heading.filter({ hasText: "Forma" }).waitFor({ timeout: 5000 });
    await page.locator("summary").click();
    await page.getByLabel("Composer request").fill("Rename Forma to Atlas");
    await page.getByText("Preview diff").click();
    await page.getByRole("checkbox", { name: /nav.html/ }).uncheck({ timeout: 10000 });
    expect(await page.locator("pre").count()).toBe(2);
    await page.getByText("Apply selected files").click();
    const start = performance.now();
    await page.getByText("Apply & verify").click();
    await heading.filter({ hasText: "Atlas" }).waitFor({ timeout: 5000 });
    const elapsed = Math.round(performance.now() - start);
    expect(elapsed).toBeLessThan(5000);
    expect(statuses).toEqual([200, 200, 200, 200]);
    const rows = await db.getProjectFiles(projectId);
    for (const row of rows) {
      expect(row.version).toBe(row.path === "index.html" ? 2 : 1);
      expect(readFileSync(join(temp, "storage/workspaces", workspace, "repo", row.path), "utf8")).toBe(row.content);
    }
    expect(rows.find(r => r.path === "nav.html")?.content).toBe(files["nav.html"]);
    const quota = await db.getOne<Record<string, unknown>>("entitlements", { org_id: orgId, feature: "ai_edits" });
    expect(Number(quota?.used_value)).toBe(1);
    console.log(`Composer signed preview updated in ${elapsed}ms; one edit charged`);
    await page.evaluate(() => window.addEventListener('message', event => {
      if (event.source === document.querySelector('iframe')?.contentWindow && event.data?.type === 'studio.pick') document.title = `${event.data.tag}:${event.data.text}`;
    }));
    await heading.click();
    await page.waitForFunction(() => document.title === 'h1:Atlas', undefined, { timeout: 3000 });
    const extra = { "tsconfig.json": "{}", "label.ts": 'const label: Brand = "Atlas";', "brand.ts": 'type Brand = "Atlas";' };
    for (const [path, content] of Object.entries(extra)) await db.insertRow("project_files", {
      project_id: projectId, path, content, version: 1, updated_by: userId, updated_at: now, created_at: now,
    });
    const current = { ...Object.fromEntries(rows.map(row => [row.path, row.content])), ...extra };
    await studioEngineRequest(identity, { projectId, path: `/api/v1/workspace/${projectId}/sync`, method: "POST", body: { files: current } });
    const buffer = page.getByLabel('Edit selected code');
    await buffer.fill('const lab');
    await page.getByText(/Tab: el: Brand/).waitFor({ timeout: 3000 });
    await buffer.press('Tab');
    expect(await buffer.inputValue()).toBe(extra['label.ts']);
    const diskHashes = () => Object.keys(current).sort().map(path => createHash("sha256")
      .update(readFileSync(join(temp, "storage/workspaces", workspace, "repo", path))).digest("hex"));
    const before = diskHashes();
    await page.getByLabel("Composer request").fill("Rename Atlas to Beacon");
    await page.getByText("Preview diff").click();
    await page.getByRole("checkbox", { name: /brand.ts/ }).uncheck({ timeout: 10000 });
    await page.getByText("Apply selected files").click();
    await page.getByText("Apply & verify").click();
    await page.getByRole("alert").filter({ hasText: "TS2322" }).waitFor({ timeout: 45000 });
    await page.getByText('Explain', { exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'declared type' }).waitFor({ timeout: 5000 });
    expect(diskHashes()).toEqual(before);
    expect(Object.fromEntries((await db.getProjectFiles(projectId)).map(row => [row.path, row.content]))).toEqual(current);
    const refunded = await db.getOne<Record<string, unknown>>("entitlements", { org_id: orgId, feature: "ai_edits" });
    expect(Number(refunded?.used_value)).toBe(1);
    expect(await heading.textContent()).toBe("Atlas");
    console.log("TS2322: five disk hashes unchanged, preview preserved, failed edit refunded");
  } finally {
    await browser?.close();
    if (child.exitCode === null) {
      const stopped = new Promise<void>(ok => child.once("exit", () => ok()));
      child.kill();
      await Promise.race([stopped, wait(3000)]);
    }
    vi.unstubAllEnvs();
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
});