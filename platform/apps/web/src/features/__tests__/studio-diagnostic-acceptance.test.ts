import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { ensureCustomProviderSeeds } from "@/features/custom-providers/bootstrap";
import { createCustomProvider } from "@/features/custom-providers/admin";
import { runAiEdit } from "@/lib/services/ai-pipeline";
import { createSignedPreviewUrl } from "@/lib/preview-token";
import { acquireWorkspaceLock, releaseWorkspaceLock, requestRunCancellation } from "@/features/editor-platform/locks";
import { createCheckpoint, rollbackCheckpoint } from "@/features/editor-platform/checkpoints";
import { refreshWorkspacePreview } from "@/features/editor-platform/preview";
import { uploadAsset } from "@/features/editor-platform/assets";
import { listHarnessTools } from "@/features/harness/registry";
import { createHarnessRun, executeHarnessRun, getHarnessRunView } from "@/features/harness/service";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let tempDir = "";
const ENV_KEY = "GROQ_API_KEY";
const ENV_VALUE = "gsk_diagnostic_test_key_1234567890";

function suffix(): string {
  return randomUUID().slice(0, 8);
}

interface GatewayCall {
  url: string;
  body: Record<string, unknown>;
  messages: Array<{ role: string; content?: string }>;
  tools?: Array<{ type?: string; function?: { name?: string } }> | undefined;
}

type GatewayHandler = (call: GatewayCall, index: number) => Response | Promise<Response>;

function openAiContent(content: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content) } }],
      usage: { prompt_tokens: 120, completion_tokens: 40 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function openAiToolCalls(calls: Array<{ tool: string; args: Record<string, unknown> }>, content: string | null = null): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content,
            tool_calls: calls.map((call, index) => ({
              id: `call_${index}_${randomUUID().slice(0, 6)}`,
              type: "function",
              function: { name: call.tool, arguments: JSON.stringify(call.args) },
            })),
          },
        },
      ],
      usage: { prompt_tokens: 140, completion_tokens: 55 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function installGateway(handler: GatewayHandler): { calls: GatewayCall[] } {
  const calls: GatewayCall[] = [];
  const originalFetch = globalThis.fetch.bind(globalThis);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith("https://api.groq.com/openai/v1/chat/completions")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const call: GatewayCall = {
        url,
        body,
        messages: Array.isArray(body.messages) ? (body.messages as Array<{ role: string; content?: string }>) : [],
        ...(Array.isArray(body.tools) ? { tools: body.tools as GatewayCall["tools"] } : {}),
      };
      calls.push(call);
      return handler(call, calls.length - 1);
    }
    return originalFetch(input as never, init);
  });
  return { calls };
}

function messageText(call: GatewayCall | undefined): string {
  return (call?.messages ?? []).map((message) => `${message.role}:${typeof message.content === "string" ? message.content : ""}`).join("\n");
}

async function createOrg(plan: "free" | "pro" = "pro"): Promise<string> {
  const store = getStore();
  const id = `diag-org-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id,
    clerk_org_id: null,
    name: `Diagnostic Org ${id.slice(-4)}`,
    slug: `diag-${suffix()}`,
    plan,
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.materializeEntitlements(id, plan);
  return id;
}

function authFor(orgId: string, userId?: string): AuthContext {
  const id = userId ?? `diag-user-${suffix()}`;
  return {
    userId: id,
    orgId,
    role: "owner",
    plan: "pro",
    email: `${id}@example.test`,
    displayName: "Diagnostic Tester",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
}

function baseFiles(extraHtml = ""): Array<{ path: string; content: string }> {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acme Studio</title>
<link rel="stylesheet" href="styles.css"><script type="module" src="app.mjs"></script></head>
<body><header><nav aria-label="Primary"><a href="#hero">Home</a><a href="about.html">About</a></nav></header>
<main><section id="hero"><h1>Acme Studio</h1><p>We design calm interfaces.</p>${extraHtml}</section></main>
<footer id="footer" data-section="footer"><p data-edit="footer-note">Built with care</p></footer></body></html>`;
  const css = `:root{--bg:#ffffff;--ink:#111111;--accent:#10b981;--radius:12px}
body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,sans-serif}
header{padding:16px 24px;border-bottom:1px solid #e5e5e5}
nav{display:flex;gap:16px}
footer{background:#ffffff;color:#111111;padding:24px}`;
  const about = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>About Acme</title><link rel="stylesheet" href="styles.css"></head><body><main><h1>About Acme Studio</h1><p>We build thoughtful tools.</p></main></body></html>`;
  return [
    { path: "index.html", content: html },
    { path: "styles.css", content: css },
    { path: "app.mjs", content: `export const studio = "acme";\n` },
    { path: "about.html", content: about },
    { path: "site.json", content: JSON.stringify({ framework: "static", brand: "acme", version: 1 }, null, 2) },
  ];
}

async function createProject(orgId: string, userId: string, files = baseFiles()): Promise<string> {
  const store = getStore();
  const id = `diag-project-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("projects", {
    id,
    org_id: orgId,
    template_id: null,
    name: "Acme Studio",
    slug: `acme-${suffix()}`,
    description: "diagnostic fixture",
    status: "draft",
    preview_url: null,
    deployed_url: null,
    current_deployment_id: null,
    sandbox_id: null,
    created_by: userId,
    last_activity_at: now,
    updated_at: now,
    archived_at: null,
    created_at: now,
  });
  for (const file of files) {
    await store.insertRow("project_files", {
      project_id: id,
      path: file.path,
      content: file.content,
      binary_key: null,
      version: 1,
      updated_by: userId,
      updated_at: now,
      created_at: now,
    });
  }
  return id;
}

async function createProvider(providerKey: string, options: { timeoutMs?: number; maxRetries?: number } = {}): Promise<string> {
  process.env[ENV_KEY] = ENV_VALUE;
  await createCustomProvider({
    actorUserId: "diag-admin",
    providerKey,
    displayName: "Diagnostic Fake Gateway",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKeyEnvVar: ENV_KEY,
    defaultModelId: "fake-1",
    modelsAvailable: ["fake-1"],
    capabilities: { tool_calling: true },
    isEnabled: true,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
  });
  return `custom:${providerKey}/fake-1`;
}

async function fileContent(projectId: string, path: string): Promise<string> {
  return (await getStore().getProjectFiles(projectId)).find((file) => file.path === path)?.content ?? "";
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-diagnostic-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  process.env.STUDIO_SANDBOX_AUTORECOVERY = "true";
  process.env[ENV_KEY] = ENV_VALUE;
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SANDBOX_SERVICE_URL;
  delete process.env.SANDBOX_SERVICE_TOKEN;
  await ensureExtensionSeed();
  await ensureAgentSeed();
  await ensureCustomProviderSeeds();
  invalidateFeaturePolicyCache();
});

afterAll(() => {
  vi.unstubAllGlobals();
  invalidateFeaturePolicyCache();
  delete process.env[ENV_KEY];
  delete process.env.STUDIO_SANDBOX_AUTORECOVERY;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 });
});

describe("Studio diagnostic acceptance: genuine iterative native-tool agent", () => {
  it("1. footer black: executes read_file then write_patch across a real native-tool loop", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const modelId = await createProvider(`diagblack${suffix()}`);
    const gateway = installGateway((call, index) => {
      if (index === 0) {
        return openAiToolCalls([{ tool: "read_file", args: { path: "styles.css" } }]);
      }
      return openAiToolCalls([
        {
          tool: "write_patch",
          args: { path: "styles.css", search: "footer{background:#ffffff;", replace: "footer{background:#000000;" },
        },
      ]);
    });
    try {
      const result = await runAiEdit({ auth, projectId, prompt: "Make the footer background black", modelConfigId: modelId });
      expect(result.agent?.status).toBe("succeeded");
      expect(result.changed.map((c) => c.path)).toContain("styles.css");
      expect(await fileContent(projectId, "styles.css")).toContain("footer{background:#000000;");
      expect(gateway.calls.length).toBeGreaterThanOrEqual(2);
      // Native tools were forwarded, and untrusted project context stayed out of the system prompt.
      expect(gateway.calls[0]!.tools?.length).toBeGreaterThanOrEqual(16);
      const systemText = gateway.calls[0]!.messages.find((m) => m.role === "system")?.content ?? "";
      expect(systemText).toContain("write_patch");
      expect(systemText).not.toContain("We design calm interfaces");
      // Tool result data was fed back to the model on the next loop step.
      const secondText = messageText(gateway.calls[1]);
      expect(secondText).toContain("--bg:#ffffff");
      expect(secondText).toContain("styles.css");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("2. footer social icons: reads and patches footer markup", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const modelId = await createProvider(`diagicons${suffix()}`);
    installGateway((_call, index) => {
      if (index === 0) return openAiToolCalls([{ tool: "read_file", args: { path: "index.html" } }]);
      return openAiToolCalls([
        {
          tool: "write_patch",
          args: {
            path: "index.html",
            search: "</footer>",
            replace: `<div class="social" aria-label="Social links"><a href="#github" aria-label="GitHub">GitHub</a><a href="#x" aria-label="X">X</a></div></footer>`,
          },
        },
      ]);
    });
    try {
      const result = await runAiEdit({ auth, projectId, prompt: "Add social icons to the footer", modelConfigId: modelId });
      expect(result.agent?.status).toBe("succeeded");
      const html = await fileContent(projectId, "index.html");
      expect(html).toContain('aria-label="GitHub"');
      expect(html).toContain('aria-label="X"');
      expect(result.agent?.verification.ok).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("3. multi-file footer color/text/icons in one request", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const modelId = await createProvider(`diagmulti${suffix()}`);
    installGateway(() =>
      openAiToolCalls([
        { tool: "grep", args: { pattern: "footer", maxResults: 20 } },
        { tool: "write_patch", args: { path: "styles.css", search: "footer{background:#ffffff;", replace: "footer{background:#0a0a0a;" } },
        {
          tool: "write_patch",
          args: {
            path: "index.html",
            search: `<p data-edit="footer-note">Built with care</p>`,
            replace: `<p data-edit="footer-note">Stay connected</p><div class="social"><a href="#github" aria-label="GitHub">GitHub</a></div>`,
          },
        },
      ]),
    );
    try {
      const result = await runAiEdit({ auth, projectId, prompt: "Update the footer: black background, change footer text to Stay connected, and add social icons", modelConfigId: modelId });
      expect(result.agent?.status).toBe("succeeded");
      const changedPaths = result.changed.map((c) => c.path);
      expect(changedPaths).toEqual(expect.arrayContaining(["styles.css", "index.html"]));
      expect(await fileContent(projectId, "styles.css")).toContain("footer{background:#0a0a0a;");
      const html = await fileContent(projectId, "index.html");
      expect(html).toContain("Stay connected");
      expect(html).toContain('aria-label="GitHub"');
      expect(result.agent?.verification.ok).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("4. navigation explanation: read-only investigation completes without fake edits", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const modelId = await createProvider(`diagexplain${suffix()}`);
    const gateway = installGateway((_call, index) => {
      if (index === 0) return openAiToolCalls([{ tool: "read_file", args: { path: "index.html" } }]);
      return openAiContent({ summary: "The header navigation links Home to #hero and About to about.html.", actions: [] });
    });
    try {
      const result = await runAiEdit({ auth, projectId, prompt: "Explain how the navigation works in this site", modelConfigId: modelId });
      expect(result.agent?.status).toBe("succeeded");
      expect(result.changed).toEqual([]);
      expect(result.assistantMessage.content).toMatch(/navigation|About|#hero/i);
      expect(await fileContent(projectId, "index.html")).toContain("<title>Acme Studio</title>");
      expect(gateway.calls.length).toBeGreaterThanOrEqual(2);
      expect(messageText(gateway.calls[1])).toContain("about.html");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("5. controlled error repair: failed exact patch feeds the real error back and the model fixes it", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const modelId = await createProvider(`diagrepair${suffix()}`);
    const gateway = installGateway((call, index) => {
      if (index === 0) {
        return openAiToolCalls([
          { tool: "grep", args: { pattern: "Acme Studio", maxResults: 5 } },
          { tool: "write_patch", args: { path: "index.html", search: "<h1>Missing Heading</h1>", replace: "<h1>Wrong</h1>" } },
        ]);
      }
      const text = messageText(call);
      expect(text).toMatch(/Search text was not found|PATCH_SEARCH_NOT_FOUND/);
      return openAiToolCalls([
        { tool: "grep", args: { pattern: "Acme Studio", maxResults: 10 } },
        { tool: "write_patch", args: { path: "index.html", search: "<h1>Acme Studio</h1>", replace: '<h1>Acme Studio <span class="badge">Beta</span></h1>' } },
      ]);
    });
    try {
      const result = await runAiEdit({ auth, projectId, prompt: "Add a status badge to the hero heading", modelConfigId: modelId });
      expect(result.agent?.status).toBe("succeeded");
      expect(await fileContent(projectId, "index.html")).toContain('class="badge">Beta</span>');
      expect(gateway.calls.length).toBeGreaterThanOrEqual(2);
      expect(result.changed.map((c) => c.path)).toContain("index.html");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("6. missing component: reports honest failure instead of false success", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const modelId = await createProvider(`diagmissing${suffix()}`);
    const before = await getStore().getProjectFiles(projectId);
    const gateway = installGateway(() =>
      openAiContent({ summary: "I could not find a pricing table component in this project.", actions: [] }),
    );
    try {
      let thrown: unknown = null;
      try {
        await runAiEdit({ auth, projectId, prompt: "Update the pricing table component to show 3 plans", modelConfigId: modelId });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeTruthy();
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      expect(message).toMatch(/could not be completed|not applied|no files/i);
      expect(message).not.toMatch(/updated|succeeded/i);
      const after = await getStore().getProjectFiles(projectId);
      expect(after.map((f) => `${f.path}:${f.content}`)).toEqual(before.map((f) => `${f.path}:${f.content}`));
      expect(gateway.calls.length).toBeGreaterThanOrEqual(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("7. concurrent user isolation: cross-user edits are denied and concurrent projects stay independent", async () => {
    const orgId = await createOrg();
    const userA = authFor(orgId);
    const userB = authFor(orgId);
    const projectA = await createProject(orgId, userA.userId);
    const projectB = await createProject(orgId, userB.userId);
    const modelIdA = await createProvider(`diagiso${suffix()}`);
    const modelIdB = await createProvider(`diagiso${suffix()}`);

    // Cross-user edit inside the same organization must be forbidden and must not call the model.
    const deniedGateway = installGateway(() => {
      throw new Error("model must not be called for a cross-user edit");
    });
    try {
      await expect(runAiEdit({ auth: userB, projectId: projectA, prompt: "Change the title to Hacked", modelConfigId: modelIdA })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(deniedGateway.calls).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }

    // Same-user concurrent run on the same project conflicts via the workspace lock.
    const lock = await acquireWorkspaceLock({ auth: userA, projectId: projectA, lockKey: "workspace", taskType: "test", ttlSeconds: 60 });
    try {
      await expect(runAiEdit({ auth: userA, projectId: projectA, prompt: "Change the title to Blocked", modelConfigId: modelIdA })).rejects.toMatchObject({ code: "CONFLICT", details: { code: "WORKSPACE_LOCKED" } });
    } finally {
      await releaseWorkspaceLock({ auth: userA, projectId: projectA, lockId: lock.id });
    }

    // Two different users' projects run concurrently without leaking changes across projects.
    const sharedGateway = installGateway((call) => {
      const text = messageText(call);
      if (text.includes("Alpha")) {
        return openAiToolCalls([
          { tool: "grep", args: { pattern: "<title>", maxResults: 5 } },
          { tool: "write_patch", args: { path: "index.html", search: "<title>Acme Studio</title>", replace: "<title>Alpha</title>" } },
        ]);
      }
      return openAiToolCalls([
        { tool: "grep", args: { pattern: "<title>", maxResults: 5 } },
        { tool: "write_patch", args: { path: "index.html", search: "<title>Acme Studio</title>", replace: "<title>Beta</title>" } },
      ]);
    });
    try {
      const [a, b] = await Promise.all([
        runAiEdit({ auth: userA, projectId: projectA, prompt: "Change the title to Alpha", modelConfigId: modelIdA }),
        runAiEdit({ auth: userB, projectId: projectB, prompt: "Change the title to Beta", modelConfigId: modelIdB }),
      ]);
      expect(a.agent?.status).toBe("succeeded");
      expect(b.agent?.status).toBe("succeeded");
      expect(await fileContent(projectA, "index.html")).toContain("<title>Alpha</title>");
      expect(await fileContent(projectA, "index.html")).not.toContain("<title>Beta</title>");
      expect(await fileContent(projectB, "index.html")).toContain("<title>Beta</title>");
      expect(await fileContent(projectB, "index.html")).not.toContain("<title>Alpha</title>");
      expect(sharedGateway.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("8. cancellation and timeout: cancellation prevents commit; provider timeout falls back safely", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const cancelModelId = await createProvider(`diagcancel${suffix()}`);
    const idempotencyKey = `diag-cancel-${suffix()}`;
    installGateway(async () => {
      await requestRunCancellation({ auth, projectId, idempotencyKey, reason: "diagnostic cancel" });
      return openAiToolCalls([
        { tool: "grep", args: { pattern: "<title>", maxResults: 5 } },
        { tool: "write_patch", args: { path: "index.html", search: "<title>Acme Studio</title>", replace: "<title>Cancelled Change</title>" } },
      ]);
    });
    try {
      await expect(runAiEdit({ auth, projectId, prompt: "Change the title to Cancelled Change", modelConfigId: cancelModelId, idempotencyKey })).rejects.toMatchObject({ code: "STUDIO_CANCELLED" });
      expect(await fileContent(projectId, "index.html")).toContain("<title>Acme Studio</title>");
      expect(await fileContent(projectId, "index.html")).not.toContain("Cancelled Change");
    } finally {
      vi.unstubAllGlobals();
    }

    const timeoutModelId = await createProvider(`diagtimeout${suffix()}`, { timeoutMs: 1000, maxRetries: 0 });
    installGateway(() => {
      const error = new Error("gateway timeout");
      error.name = "TimeoutError";
      throw error;
    });
    try {
      const started = Date.now();
      const result = await runAiEdit({ auth, projectId, prompt: "Change the title to Timed Fallback", modelConfigId: timeoutModelId });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(result.model.provider).toBe("getlayers");
      expect(await fileContent(projectId, "index.html")).toContain("<title>Timed Fallback</title>");
      const audit = await getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId, action: "custom_provider.fallback" });
      expect(audit.length).toBeGreaterThanOrEqual(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("9. preview consistency: inline assets/subpages, fresh signed token, and rollback resync", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const projectId = await createProject(orgId, auth.userId, baseFiles('<img src="assets/logo.png" alt="Acme logo">'));
    await uploadAsset({ auth, projectId, name: "logo.png", path: "assets/logo.png", mimeType: "image/png", contentBase64: png.toString("base64") });

    const preview = await getStore().getProjectFilePreview(projectId);
    expect(preview.html).toContain('data-source="styles.css"');
    expect(preview.html).toContain("--bg:#ffffff");
    expect(preview.html).toContain('data-source="app.mjs"');
    expect(preview.html).toContain('export const studio = "acme";');

    const signed = createSignedPreviewUrl(projectId, 900, { orgId, userId: auth.userId });
    const signedUrl = new URL(signed.url);
    const rootRoute = await import("@/app/preview/[projectId]/route");
    const catchAllRoute = await import("@/app/preview/[projectId]/[...path]/route");
    const rootResponse = await rootRoute.GET(new Request(signed.url), { params: Promise.resolve({ projectId }) });
    expect(rootResponse.status).toBe(200);
    const csp = rootResponse.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("img-src data:");
    expect(csp).toContain("style-src 'unsafe-inline'");
    expect(csp).toContain("connect-src 'none'");
    const rootHtml = await rootResponse.text();
    expect(rootHtml).toContain("--bg:#ffffff");
    expect(rootHtml).toContain("data:image/png;base64,");
    expect(rootHtml).toContain(`/preview/${projectId}/about.html?`);
    expect(rootHtml).not.toMatch(/<script[^>]+src=["']app\.mjs["']/);

    const qs = signedUrl.search;
    const aboutResponse = await catchAllRoute.GET(new Request(`http://localhost/preview/${projectId}/about.html${qs}`), {
      params: Promise.resolve({ projectId, path: ["about.html"] }),
    });
    expect(aboutResponse.status).toBe(200);
    expect(await aboutResponse.text()).toContain("About Acme Studio");

    const assetResponse = await catchAllRoute.GET(new Request(`http://localhost/preview/${projectId}/asset/assets/logo.png${qs}`), {
      params: Promise.resolve({ projectId, path: ["asset", "assets", "logo.png"] }),
    });
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await assetResponse.arrayBuffer()).equals(png)).toBe(true);

    const badTokenResponse = await catchAllRoute.GET(new Request(`http://localhost/preview/${projectId}/about.html?org=${orgId}&exp=${signedUrl.searchParams.get("exp")}&token=deadbeef`), {
      params: Promise.resolve({ projectId, path: ["about.html"] }),
    });
    expect(badTokenResponse.status).toBe(401);

    // Refresh mints a fresh non-expired token and confirms the workspace version.
    const refreshed = await refreshWorkspacePreview({ auth, projectId });
    expect(refreshed.signedPreview.expiresAt).toBeTruthy();
    expect(Date.parse(refreshed.signedPreview.expiresAt)).toBeGreaterThan(Date.now());
    expect(refreshed.versionConfirmed).toBe(true);

    // Rollback restores canonical files and resyncs the persisted code index/preview state.
    const checkpoint = await createCheckpoint({ auth, projectId, label: "diag-before", force: true });
    await getStore().applyFileOperations({
      orgId,
      projectId,
      userId: auth.userId,
      promptMessageId: null,
      createdByAi: true,
      operations: [{ op: "update_file", path: "index.html", content: (await fileContent(projectId, "index.html")).replace("<title>Acme Studio</title>", "<title>Changed Title</title>"), summary: "change title" }],
    });
    expect(await fileContent(projectId, "index.html")).toContain("Changed Title");
    const rolled = await rollbackCheckpoint(auth, projectId, checkpoint.id);
    expect(rolled.changed.some((change) => change.path === "index.html")).toBe(true);
    expect(await fileContent(projectId, "index.html")).toContain("<title>Acme Studio</title>");
    expect(await fileContent(projectId, "index.html")).not.toContain("Changed Title");
    const indexRows = await getStore().list<Record<string, unknown>>("project_code_index", { project_id: projectId }, { orderBy: "index_version", ascending: false, limit: 1 });
    expect(indexRows.length).toBeGreaterThan(0);
    const metadata = (indexRows[0]?.metadata ?? {}) as Record<string, unknown>;
    expect(metadata).toHaveProperty("ast");
    expect(metadata).toHaveProperty("components");
    const refreshedAfterRollback = await refreshWorkspacePreview({ auth, projectId });
    expect(refreshedAfterRollback.versionConfirmed).toBe(true);
    const rootAfterRollback = await rootRoute.GET(new Request(refreshedAfterRollback.signedPreview.url), { params: Promise.resolve({ projectId }) });
    expect(await rootAfterRollback.text()).toContain("<title>Acme Studio</title>");
  });

  it("10. gateway failure and truthful local model label", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const modelId = await createProvider(`diagfail${suffix()}`, { maxRetries: 0 });
    installGateway(() => new Response(JSON.stringify({ error: "upstream gateway failed with secret sk-should-not-leak" }), { status: 502, headers: { "content-type": "application/json" } }));
    try {
      const result = await runAiEdit({ auth, projectId, prompt: "Change the title to Gateway Fallback", modelConfigId: modelId });
      expect(result.model.provider).toBe("getlayers");
      expect(result.model.model_id).toBe("studio-local-v1");
      expect(result.model.display_name).toBe("Studio Local Engine");
      expect(result.assistantMessage.content).not.toContain("sk-should-not-leak");
      expect(result.assistantMessage.content).not.toMatch(/HTTP 502|upstream gateway failed/i);
      expect(await fileContent(projectId, "index.html")).toContain("<title>Gateway Fallback</title>");
      const audit = await getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId, action: "custom_provider.fallback" });
      expect(audit.length).toBeGreaterThanOrEqual(1);
    } finally {
      vi.unstubAllGlobals();
    }

    // Even if a legacy DB row has a misleading label, API presentation is truthful.
    const store = getStore();
    const localModel = (await store.listModelConfigs(true)).find((model) => model.provider === "getlayers" && model.model_id === "studio-local-v1");
    expect(localModel).toBeTruthy();
    await store.updateRows("ai_model_configs", { id: localModel!.id }, { display_name: "deepseek-v4 flash" });
    try {
      const normalized = (await store.listModelConfigs(true)).find((model) => model.id === localModel!.id);
      expect(normalized?.display_name).toBe("Studio Local Engine");
      expect((await store.getModelConfig(localModel!.id))?.display_name).toBe("Studio Local Engine");
    } finally {
      await store.updateRows("ai_model_configs", { id: localModel!.id }, { display_name: localModel!.display_name });
    }
    expect(existsSync(join(process.cwd(), "../../packages/db/supabase/migrations/4722_fix_local_model_label.sql")) || existsSync(join(process.cwd(), "supabase/migrations/4722_fix_local_model_label.sql"))).toBe(true);
  });

  it("11. configured harness model iterates with the full 90-tool catalog and preserves tool result data", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const providerKey = `diagharness${suffix()}`;
    const customModelId = await createProvider(providerKey);
    const store = getStore();
    const seededRoutes = await store.list<Record<string, unknown>>("agent_model_routes", {});
    expect(seededRoutes.length).toBeGreaterThan(0);
    const localModel = (await store.listModelConfigs(true)).find((model) => model.provider === "getlayers");
    for (const route of seededRoutes) {
      await store.updateRows("agent_model_routes", { id: route.id }, {
        provider: providerKey,
        model_config_id: localModel!.id,
        model_id: customModelId,
        required_capabilities: ["coding"],
        fallback_provider: null,
        fallback_model_id: null,
        fallback_model_config_id: null,
        enabled: true,
      });
    }

    const allTools = listHarnessTools();
    const gateway = installGateway((call, index) => {
      if (index === 0) {
        expect(call.tools?.length ?? 0).toBeGreaterThanOrEqual(80);
        expect(messageText(call)).toContain("workspace_write_file");
        return openAiToolCalls([{ tool: "workspace_read_file", args: { path: "index.html" } }]);
      }
      if (index === 1) {
        expect(messageText(call)).toContain("We design calm interfaces");
        expect(messageText(call)).toMatch(/TOOL RESULTS|data:/);
        return openAiToolCalls([{ tool: "workspace_replace_in_file", args: { path: "index.html", search: "Built with care", replace: "Stay connected", all: false } }]);
      }
      return openAiContent({ summary: "Updated the footer text and verified the change.", toolCalls: [] });
    });
    let runId = "";
    try {
      const run = await createHarnessRun({
        auth,
        projectId,
        prompt: "Change the footer text to Stay connected in index.html",
        permissionMode: "workspace_auto",
        modelAdapter: "configured",
      });
      runId = String(run.id);
      const finished = await executeHarnessRun(runId, auth);
      expect(finished.state, JSON.stringify({ error: finished.error, summary: finished.summary, calls: gateway.calls.length })).toBe("COMPLETED");
      expect(await fileContent(projectId, "index.html")).toContain("Stay connected");
      const view = await getHarnessRunView(auth, runId);
      const planEvents = (view.events as Array<Record<string, unknown>>).filter((event) => event.type === "agent.plan.created" && Number((event.payload as Record<string, unknown>)?.toolCatalogSize ?? 0) > 0);
      expect(planEvents.length).toBeGreaterThan(0);
      expect(Number((planEvents[0]!.payload as Record<string, unknown>).toolCatalogSize)).toBe(allTools.length);
      expect(gateway.calls.length).toBeGreaterThanOrEqual(3);
      expect(gateway.calls[0]!.tools?.length).toBe(allTools.length);
    } finally {
      vi.unstubAllGlobals();
      for (const route of seededRoutes) {
        await store.updateRows("agent_model_routes", { id: route.id }, {
          provider: route.provider,
          model_config_id: route.model_config_id,
          model_id: route.model_id,
          required_capabilities: route.required_capabilities,
          fallback_provider: route.fallback_provider ?? null,
          fallback_model_id: route.fallback_model_id ?? null,
          fallback_model_config_id: route.fallback_model_config_id ?? null,
          enabled: true,
        });
      }
    }

    // Lock conflict on a launched run must land FAILED, never stuck QUEUED.
    const lock = await acquireWorkspaceLock({ auth, projectId, lockKey: "workspace", taskType: "test", ttlSeconds: 60 });
    let blockedRunId = "";
    try {
      const blocked = await createHarnessRun({ auth, projectId, prompt: "Inspect the project", permissionMode: "workspace_auto" });
      blockedRunId = String(blocked.id);
      await expect(executeHarnessRun(blockedRunId, auth)).rejects.toMatchObject({ code: "CONFLICT" });
      const view = await getHarnessRunView(auth, blockedRunId);
      expect(view.state).toBe("FAILED");
      expect(String(view.error)).toMatch(/locked|lock/i);
    } finally {
      await releaseWorkspaceLock({ auth, projectId, lockId: lock.id });
    }
    expect(runId).toBeTruthy();
  });
});
