import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@getlayers/shared";

const authState = vi.hoisted(() => ({ auth: null as AuthContext | null }));
const legacyState = vi.hoisted(() => ({ calls: 0 }));

vi.mock("@/lib/auth", () => ({
  requireAuthContext: async () => {
    if (!authState.auth) throw new Error("auth not configured in test");
    return authState.auth;
  },
}));

vi.mock("@/app/api/editor/projects/[id]/edit/stream/route", () => ({
  POST: async () => {
    legacyState.calls += 1;
    return new Response('event: result\ndata: {"fallback":true}\n\n', {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    });
  },
}));

import { getStore } from "@getlayers/db";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { POST as studioChatPOST } from "@/app/api/studio/chat/route";
import { POST as terminalRunPOST } from "@/app/api/studio/terminal/[id]/run/route";

const ENGINE_URL = "http://studio-engine.test";
const ENGINE_SECRET = "studio-engine-test-secret-0123456789abcdef";

let tempDir = "";

function suffix(): string {
  return randomUUID().slice(0, 8);
}

function authFor(orgId: string, userId: string): AuthContext {
  return {
    userId,
    orgId,
    role: "owner",
    plan: "pro",
    email: `${userId}@example.test`,
    displayName: "BFF Tester",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
}

async function createProject(initialHtml = "<!doctype html><html><body><h1>Forma</h1></body></html>"): Promise<{ orgId: string; userId: string; projectId: string }> {
  const store = getStore();
  const orgId = `bff-org-${suffix()}`;
  const userId = `bff-user-${suffix()}`;
  const projectId = `bff-project-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id: orgId,
    clerk_org_id: null,
    name: "BFF Test Org",
    slug: `bff-${suffix()}`,
    plan: "pro",
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.materializeEntitlements(orgId, "pro");
  await store.insertRow("projects", {
    id: projectId,
    org_id: orgId,
    template_id: null,
    name: "Forma BFF",
    slug: `forma-bff-${suffix()}`,
    description: "BFF test project",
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
  await store.insertRow("project_files", {
    project_id: projectId,
    path: "index.html",
    content: initialHtml,
    binary_key: null,
    version: 1,
    updated_by: userId,
    updated_at: now,
    created_at: now,
  });
  authState.auth = authFor(orgId, userId);
  return { orgId, userId, projectId };
}

async function setQuota(orgId: string, limit: number, used: number): Promise<void> {
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("entitlements", { org_id: orgId, feature: "ai_edits" });
  if (existing) await store.updateRows("entitlements", { org_id: orgId, feature: "ai_edits" }, { limit_value: limit, used_value: used });
  else {
    const now = new Date().toISOString();
    await store.insertRow("entitlements", { org_id: orgId, feature: "ai_edits", limit_value: limit, used_value: used, period_start: now, period_end: now, updated_at: now });
  }
}

async function quotaUsed(orgId: string): Promise<number> {
  const row = await getStore().getOne<Record<string, unknown>>("entitlements", { org_id: orgId, feature: "ai_edits" });
  return Number(row?.used_value ?? 0);
}

function sseResponse(events: Array<[string, unknown]>): Response {
  const text = events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
  );
}

function parseSse(text: string): Array<{ event: string; data: Record<string, unknown> }> {
  return text
    .split(/\n\n/)
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      let event = "message";
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      return { event, data: JSON.parse(dataLines.join("\n")) as Record<string, unknown> };
    });
}

interface EngineCall {
  url: string;
  init: RequestInit;
}

function installEngineFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): EngineCall[] {
  const calls: EngineCall[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  });
  return calls;
}

function chatRequest(projectId: string, body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/studio/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, ...body }),
  });
}

function verifyJwt(token: string, secret: string): Record<string, unknown> {
  const [header, payload, signature] = token.split(".");
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  expect(signature).toBe(expected);
  expect(JSON.parse(Buffer.from(header ?? "", "base64url").toString("utf8"))).toMatchObject({ alg: "HS256", typ: "JWT" });
  return JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-studio-engine-bff-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.STUDIO_ENGINE_URL = ENGINE_URL;
  process.env.STUDIO_ENGINE_JWT_SECRET = ENGINE_SECRET;
  await ensureExtensionSeed();
  await ensureAgentSeed();
});

beforeEach(() => {
  process.env.STUDIO_ENGINE_URL = ENGINE_URL;
  process.env.STUDIO_ENGINE_JWT_SECRET = ENGINE_SECRET;
  legacyState.calls = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  delete process.env.STUDIO_ENGINE_URL;
  delete process.env.STUDIO_ENGINE_JWT_SECRET;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Studio engine BFF", () => {
  it("streams correlated task envelopes without tool arguments", async () => {
    const { projectId } = await createProject();
    installEngineFetch(() => sseResponse([
      ["tool_call", { tool: "read_file", success: true, arguments: { content: "private fixture body" } }],
      ["result", { status: "completed", mode: "chat", summary: "Hello", files_changed: [], verification: { readOnly: true }, stages: [] }],
    ]));
    const input = { prompt: "Hello", mode: "chat", structuredEvents: true, idempotencyKey: `typed-${suffix()}` };
    const response = await studioChatPOST(chatRequest(projectId, input));
    const raw = await response.text();
    expect(raw).not.toContain("private fixture body");
    const events = parseSse(raw);
    expect(events.map(e => e.event)).toEqual(expect.arrayContaining(["task.started", "task.tool_call", "task.summary", "task.done"]));
    expect(new Set(events.map(e => e.data.run_id)).size).toBe(1);
    const resumed = chatRequest(projectId, input);
    resumed.headers.set("Last-Event-ID", String(events[0]?.data.id));
    expect(parseSse(await (await studioChatPOST(resumed)).text())).toEqual(events.slice(1));
    const unrelated = chatRequest(projectId, { ...input, idempotencyKey: `other-${suffix()}` });
    unrelated.headers.set("Last-Event-ID", String(events[0]?.data.id));
    expect((await studioChatPOST(unrelated)).status).toBe(409);
    for (const event of events) {
      expect(event.data.type).toBe(event.event);
      expect(raw).toContain(`id: ${event.data.id}\n`);
    }
  });

  it("signs HS256 service tokens with project-bound claims and keeps chat read-only", async () => {
    const { orgId, userId, projectId } = await createProject();
    const calls = installEngineFetch((url) => {
      if (url.endsWith("/api/v1/agent/task")) {
        return sseResponse([
          ["started", { task_id: "task-chat", status: "running" }],
          ["mode_classified", { mode: "chat", confidence: 0.99, clarification_needed: false }],
          ["token", { text: "Hi! I'm ready to help." }],
          ["result", { status: "completed", mode: "chat", run_id: "engine-chat-1", summary: "Hi! I'm ready to help.", files_changed: [], verification: { ok: true, readOnly: true, visionChecks: { passed: true } }, stages: [{ stage: "completed", status: "completed" }], tokens_used: 20, cost_usd: 0, mode_confidence: 0.99, recovered: false }],
          ["done", { task_id: "task-chat", status: "completed" }],
        ]);
      }
      throw new Error(`Unexpected engine URL: ${url}`);
    });

    const response = await studioChatPOST(chatRequest(projectId, { prompt: "Hi", mode: "auto", idempotencyKey: `bff-chat-${suffix()}` }));
    expect(response.status).toBe(200);
    const bodyText = await response.text();
    const events = parseSse(bodyText);
    expect(events.some((event) => event.event === "mode_classified")).toBe(true);
    expect(events.some((event) => event.event === "token")).toBe(true);
    const result = events.find((event) => event.event === "result")?.data;
    expect(result).toBeTruthy();
    expect((result?.agent as Record<string, unknown>).mode).toBe("chat");
    expect((result?.changed as unknown[]).length).toBe(0);

    const engineCall = calls.find((call) => call.url.endsWith("/api/v1/agent/task"));
    expect(engineCall).toBeTruthy();
    const authHeader = new Headers(engineCall?.init.headers).get("authorization") ?? "";
    expect(authHeader.startsWith("Bearer ")).toBe(true);
    const claims = verifyJwt(authHeader.slice(7), ENGINE_SECRET);
    expect(claims).toMatchObject({ org_id: orgId, user_id: userId, project_id: projectId, is_admin: false });
    expect(typeof claims.exp).toBe("number");
    expect(await quotaUsed(orgId)).toBe(0);
    const files = await getStore().getProjectFiles(projectId);
    expect(files.find((file) => file.path === "index.html")?.version).toBe(1);
    expect(JSON.stringify(result)).not.toContain("<!doctype html>");
  });

  it("decrements quota once, commits engine files with version history and streams stages", async () => {
    const { orgId, projectId } = await createProject();
    await setQuota(orgId, 5, 0);
    const updatedHtml = "<!doctype html><html><body><h1>abhibhi</h1></body></html>";
    let taskBody: unknown = null;
    installEngineFetch((url, init) => {
      if (url.endsWith("/api/v1/agent/task")) {
        const parsedTaskBody = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        taskBody = parsedTaskBody;
        return sseResponse([
          ["started", { task_id: String(parsedTaskBody.task_id), status: "running" }],
          ["mode_classified", { mode: "build", confidence: 0.95, clarification_needed: false }],
          ["stage_progress", { stage: "planning", status: "running", detail: "1 tool call planned" }],
          ["stage_progress", { stage: "verifying", status: "completed", detail: "All verification checks passed" }],
          ["verification_result", { ok: true, checks: { build: "passed" }, failed_reasons: [] }],
          ["result", {
            status: "completed",
            mode: "build",
            run_id: "engine-build-1",
            summary: "Renamed forma to abhibhi in 1 file, Build passed, tests skipped, preview confirmed the updated content is visible.",
            files_changed: ["index.html"],
            verification: {
              ok: true,
              buildOk: true,
              testsOk: false,
              visionChecks: { passed: true },
              checks: { build: "passed", tests: "skipped", dom_check: "passed", pixel_check: "skipped", click_check: "skipped" },
              smokeTests: [],
              failedReasons: [],
              domChecks: { expectedTexts: [{ expected: "abhibhi", passed: true }], forbiddenTexts: [{ forbidden: "forma", passed: true }] },
              readOnly: false,
            },
            stages: [{ stage: "planning", status: "completed" }, { stage: "verifying", status: "completed" }],
            tokens_used: 120,
            cost_usd: 0.01,
            mode_confidence: 0.95,
            recovered: false,
          }],
          ["done", { task_id: String(parsedTaskBody.task_id), status: "completed" }],
        ]);
      }
      if (url.includes(`/api/v1/files/${projectId}/index.html`)) return Response.json({ content: updatedHtml });
      throw new Error(`Unexpected engine URL: ${url}`);
    });

    const response = await studioChatPOST(chatRequest(projectId, { prompt: "Rename forma to abhibhi", mode: "build", idempotencyKey: `bff-build-${suffix()}` }));
    expect(response.status).toBe(200);
    const bodyText = await response.text();
    const events = parseSse(bodyText);
    expect(events.some((event) => event.event === "stage_progress")).toBe(true);
    expect(events.some((event) => event.event === "verification_result")).toBe(true);
    const result = events.find((event) => event.event === "result")?.data as Record<string, unknown> | undefined;
    expect(result).toBeTruthy();
    const agent = result?.agent as Record<string, unknown>;
    expect(agent.mode).toBe("build");
    expect(agent.editsRemaining).toBe(4);
    expect(agent.quotaCharged).toBe(true);
    expect((result?.changed as Array<{ path: string }>).map((item) => item.path)).toEqual(["index.html"]);
    // No source content leaks through the stream or result payload.
    expect(bodyText).not.toContain("<!doctype html>");
    expect(bodyText).not.toContain("abhibhi</h1>");
    expect(taskBody).toBeTruthy();
    expect((taskBody as Record<string, unknown>).project_id).toBe(projectId);
    expect((taskBody as Record<string, unknown>).files).toMatchObject({ "index.html": expect.stringContaining("Forma") });
    expect((taskBody as Record<string, unknown>).locked_mode).toBe("build");

    expect(await quotaUsed(orgId)).toBe(1);
    const files = await getStore().getProjectFiles(projectId);
    const index = files.find((file) => file.path === "index.html");
    expect(index?.content).toBe(updatedHtml);
    expect(index?.version).toBe(2);
    const runs = await getStore().list<Record<string, unknown>>("studio_agent_runs", { project_id: projectId });
    expect(runs[0]?.status).toBe("succeeded");
    expect(runs[0]?.mode).toBe("build");
    const generations = await getStore().list<Record<string, unknown>>("generation_runs", { project_id: projectId });
    expect(generations[0]?.status).toBe("succeeded");
  });

  it("blocks edit reservation at quota zero with 402 while read-only auto chat still works", async () => {
    const { orgId, projectId } = await createProject();
    await setQuota(orgId, 5, 5);
    const calls = installEngineFetch(() => {
      throw new Error("Engine should not be called when edit quota is exhausted.");
    });
    const blocked = await studioChatPOST(chatRequest(projectId, { prompt: "Make the header black", mode: "build", idempotencyKey: `bff-quota-${suffix()}` }));
    expect(blocked.status).toBe(402);
    const blockedBody = (await blocked.json()) as { error?: { code?: string } };
    expect(blockedBody.error?.code).toBe("ENTITLEMENT_REQUIRED");
    expect(calls).toHaveLength(0);
    expect(await quotaUsed(orgId)).toBe(5);

    const chatCalls = installEngineFetch((url) => {
      if (url.endsWith("/api/v1/agent/task")) {
        return sseResponse([
          ["result", { status: "completed", mode: "chat", run_id: "engine-chat-zero", summary: "Hi! Ready to help.", files_changed: [], verification: { ok: true, readOnly: true }, stages: [], tokens_used: 8, cost_usd: 0, recovered: false }],
          ["done", { status: "completed" }],
        ]);
      }
      throw new Error(`Unexpected engine URL: ${url}`);
    });
    const chat = await studioChatPOST(chatRequest(projectId, { prompt: "Hi", mode: "auto", idempotencyKey: `bff-chat-zero-${suffix()}` }));
    expect(chat.status).toBe(200);
    const chatEvents = parseSse(await chat.text());
    const chatResult = chatEvents.find((event) => event.event === "result")?.data;
    expect((chatResult?.agent as Record<string, unknown>).mode).toBe("chat");
    expect(chatCalls.length).toBe(1);
    expect(await quotaUsed(orgId)).toBe(5);
  });

  it("denies cross-user workspace access before contacting the engine and denies terminal cross-owner calls", async () => {
    const { projectId } = await createProject();
    const calls = installEngineFetch(() => {
      throw new Error("Engine should not be called for unauthorized callers.");
    });
    authState.auth = { ...(authState.auth as AuthContext), userId: `intruder-${suffix()}` };
    const denied = await studioChatPOST(chatRequest(projectId, { prompt: "Hi", mode: "chat", idempotencyKey: `bff-tenant-${suffix()}` }));
    expect(denied.status).toBe(403);
    expect(calls).toHaveLength(0);

    const terminal = await terminalRunPOST(
      new Request(`http://localhost/api/studio/terminal/${projectId}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "npm --version" }),
      }),
      { params: Promise.resolve({ id: projectId }) },
    );
    expect(terminal.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("falls back to the documented TypeScript stream when the engine is not configured", async () => {
    const { projectId } = await createProject();
    delete process.env.STUDIO_ENGINE_URL;
    delete process.env.STUDIO_ENGINE_JWT_SECRET;
    const response = await studioChatPOST(chatRequest(projectId, { prompt: "Hi", mode: "chat", idempotencyKey: `bff-fallback-${suffix()}` }));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"fallback":true');
    expect(legacyState.calls).toBe(1);
  });
});
