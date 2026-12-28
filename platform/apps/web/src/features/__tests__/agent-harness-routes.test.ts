import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });

const mockState = vi.hoisted(() => ({
  auth: {
    userId: "harness-route-user-a",
    orgId: "harness-route-org",
    role: "owner" as "owner" | "admin" | "member",
    plan: "pro" as const,
    email: "harness-route@example.test",
    displayName: "Harness Route",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [] as string[],
    isDemo: false,
  },
}));

vi.mock("@/lib/auth", () => ({
  requireAuthContext: async () => mockState.auth,
  getAuthContext: async () => mockState.auth,
  requirePlatformAdmin: async () => mockState.auth,
  requireStrictAuthContext: async () => mockState.auth,
}));

import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { GET as toolsRoute } from "@/app/api/editor/tools/harness/route";
import { GET as listRunsRoute, POST as createRunRoute } from "@/app/api/editor/projects/[id]/harness/runs/route";
import { GET as getRunRoute } from "@/app/api/editor/projects/[id]/harness/runs/[runId]/route";
import { POST as cancelRunRoute } from "@/app/api/editor/projects/[id]/harness/runs/[runId]/cancel/route";
import { POST as approveRunRoute } from "@/app/api/editor/projects/[id]/harness/runs/[runId]/approve/route";
import { GET as runStreamRoute } from "@/app/api/editor/projects/[id]/harness/runs/[runId]/stream/route";
import { GET as memoryRoute, POST as saveMemoryRoute } from "@/app/api/editor/projects/[id]/harness/memory/route";
import { POST as subagentRoute } from "@/app/api/editor/projects/[id]/harness/subagents/route";
import { GET as processesRoute } from "@/app/api/editor/projects/[id]/harness/processes/route";
import { createHarnessRun, executeHarnessRun, waitForHarnessRun } from "@/features/harness/service";
import type { HarnessModelAdapter } from "@/features/harness/types";

let tempDir = "";
let orgId = "";
let otherOrgId = "";
let projectId = "";
let otherProjectId = "";
const userIdA = "harness-route-user-a";
const userIdB = "harness-route-user-b";

function suffix(): string {
  return randomUUID().slice(0, 8);
}
function ctx<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}
function asAuth(userId: string, org: string): void {
  mockState.auth = {
    userId,
    orgId: org,
    role: "owner",
    plan: "pro",
    email: `${userId}@example.test`,
    displayName: "Harness Route",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
}

async function seedOrg(id: string): Promise<void> {
  const store = getStore();
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id,
    clerk_org_id: null,
    name: `Harness Route Org ${id}`,
    slug: `harness-route-${id}`,
    plan: "pro",
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.materializeEntitlements(id, "pro");
}

async function seedProject(id: string, org: string, owner: string, files: Array<{ path: string; content: string }>): Promise<void> {
  const store = getStore();
  const now = new Date().toISOString();
  await store.insertRow("projects", {
    id,
    org_id: org,
    template_id: null,
    name: "Harness Route Project",
    slug: `harness-route-project-${id}`,
    description: "route test",
    status: "draft",
    preview_url: null,
    deployed_url: null,
    current_deployment_id: null,
    sandbox_id: null,
    created_by: owner,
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
      updated_by: owner,
      updated_at: now,
      created_at: now,
    });
  }
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-harness-routes-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.HARNESS_WORKSPACE_DIR = join(tempDir, "workspaces");
  process.env.ALLOW_DEMO_MODE = "true";
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  await ensureExtensionSeed();
  invalidateFeaturePolicyCache();
  orgId = `harness-route-org-${suffix()}`;
  otherOrgId = `harness-route-org-${suffix()}`;
  await seedOrg(orgId);
  await seedOrg(otherOrgId);
  projectId = `harness-route-project-${suffix()}`;
  otherProjectId = `harness-route-project-${suffix()}`;
  await seedProject(projectId, orgId, userIdA, [
    { path: "index.html", content: `<!doctype html><html><head><title>Route</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Hello Route</h1></body></html>` },
    { path: "notes.txt", content: "route notes" },
  ]);
  await seedProject(otherProjectId, orgId, userIdA, [{ path: "index.html", content: `<!doctype html><html><head><title>Other</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Other</h1></body></html>` }]);
});

beforeEach(() => {
  asAuth(userIdA, orgId);
});

afterAll(async () => {
  invalidateFeaturePolicyCache();
  delete process.env.HARNESS_WORKSPACE_DIR;
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  if (tempDir) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // disposable temp directory
    }
  }
});

describe("Agent harness API routes", () => {
  it("exposes tool catalog, memory, subagent and process endpoints with ownership enforcement", async () => {
    const tools = await toolsRoute();
    expect(tools.status).toBe(200);
    const toolsBody = await tools.json();
    expect(JSON.stringify(toolsBody.data.tools.map((tool: { id: string }) => tool.id))).toContain("workspace_write_file");
    expect(JSON.stringify(toolsBody)).not.toContain("workspaceRoot");

    const memorySave = await saveMemoryRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/harness/memory`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ layer: "preference", memoryKey: "tone", content: { style: "concise" } }) }),
      ctx({ id: projectId }),
    );
    expect(memorySave.status).toBe(201);
    const memoryList = await memoryRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/memory`), ctx({ id: projectId }));
    expect(memoryList.status).toBe(200);
    expect(JSON.stringify(await memoryList.json())).toContain("concise");

    const subagent = await subagentRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/harness/subagents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "repository_explorer", task: "Inspect routes", plan: [{ tool: "workspace_write_file", args: { path: "denied.txt", content: "no" } }] }) }),
      ctx({ id: projectId }),
    );
    expect(subagent.status).toBe(201);
    const subagentBody = await subagent.json();
    expect(subagentBody.data.subagent.status).toBe("failed");
    expect(JSON.stringify(subagentBody)).toContain("TOOL_NOT_ALLOWED");

    const processes = await processesRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/processes`), ctx({ id: projectId }));
    expect(processes.status).toBe(200);
    expect(JSON.stringify(await processes.json())).toContain("devServers");

    asAuth(userIdB, orgId);
    expect((await memoryRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/memory`), ctx({ id: projectId }))).status).toBe(403);
    asAuth(userIdA, otherOrgId);
    expect((await processesRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/processes`), ctx({ id: projectId }))).status).toBe(404);
  });

  it("creates, streams, reads, cancels and refuses cross-project/cross-user harness runs", async () => {
    asAuth(userIdA, orgId);
    const create = await createRunRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/harness/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "Inspect the project and summarize its structure", permissionMode: "workspace_auto" }) }),
      ctx({ id: projectId }),
    );
    expect(create.status).toBe(202);
    const created = await create.json();
    const runId = String(created.data.run.id);
    const finished = await waitForHarnessRun({ ...mockState.auth }, runId);
    expect(finished.state).toBe("COMPLETED");

    const list = await listRunsRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/runs`), ctx({ id: projectId }));
    expect(list.status).toBe(200);
    expect(JSON.stringify(await list.json())).toContain(runId);

    const read = await getRunRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/runs/${runId}`), ctx({ id: projectId, runId }));
    expect(read.status).toBe(200);
    expect(JSON.stringify(await read.json())).toContain("\"state\":\"COMPLETED\"");

    const wrongProject = await getRunRoute(new Request(`http://localhost/api/editor/projects/${otherProjectId}/harness/runs/${runId}`), ctx({ id: otherProjectId, runId }));
    expect(wrongProject.status).toBe(404);

    const stream = await runStreamRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/runs/${runId}/stream?after=0`), ctx({ id: projectId, runId }));
    expect(stream.status).toBe(200);
    const reader = stream.body?.getReader();
    expect(reader).toBeTruthy();
    const decoder = new TextDecoder();
    let text = "";
    for (let i = 0; i < 80 && reader; i += 1) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) text += decoder.decode(value, { stream: true });
      if (text.includes("event: done")) break;
    }
    expect(text).toContain("event: run");
    expect(text).toContain("harness.event");
    expect(text).toContain("event: done");

    asAuth(userIdB, orgId);
    const otherUser = await getRunRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/runs/${runId}`), ctx({ id: projectId, runId }));
    expect(otherUser.status).toBe(403);
    asAuth(userIdA, otherOrgId);
    const otherOrg = await getRunRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/runs/${runId}`), ctx({ id: projectId, runId }));
    expect(otherOrg.status).toBe(404);

    // Cancel an actively waiting run through the route.
    asAuth(userIdA, orgId);
    const auth: AuthContext = { ...mockState.auth };
    const gate = { entered: () => {}, release: () => {} };
    const entered = new Promise<void>((resolvePromise) => { gate.entered = resolvePromise; });
    const release = new Promise<void>((resolvePromise) => { gate.release = resolvePromise; });
    const model: HarnessModelAdapter = {
      name: "route-cancel-model",
      async nextTurn() {
        gate.entered();
        await release;
        return { final: true, toolCalls: [], finalSummary: "Done." };
      },
    };
    const run = await createHarnessRun({ auth, projectId, prompt: "Inspect cancel flow", permissionMode: "workspace_auto" });
    const cancelId = String(run.id);
    const execution = executeHarnessRun(cancelId, auth, { model });
    await entered;
    const cancelResponse = await cancelRunRoute(new Request(`http://localhost/api/editor/projects/${projectId}/harness/runs/${cancelId}/cancel`, { method: "POST" }), ctx({ id: projectId, runId: cancelId }));
    expect(cancelResponse.status).toBe(200);
    expect((await cancelResponse.json()).data.run.state).toBe("CANCELLED");
    gate.release();
    await execution.catch(() => undefined);
  });

  it("routes approval decisions and rejects them without executing destructive work", async () => {
    asAuth(userIdA, orgId);
    const auth: AuthContext = { ...mockState.auth };
    const scripted: HarnessModelAdapter = {
      name: "route-approval-model",
      async nextTurn(input) {
        if (input.history.some((message) => message.role === "tool")) return { final: true, toolCalls: [], finalSummary: "Done." };
        return { thought: "Delete", toolCalls: [{ id: "route-del", tool: "workspace_delete_file", args: { path: "notes.txt" } }], final: false };
      },
    };
    const created = await createHarnessRun({ auth, projectId, prompt: "Delete notes.txt", permissionMode: "workspace_auto" });
    const paused = await executeHarnessRun(String(created.id), auth, { model: scripted });
    expect(paused.state).toBe("AWAITING_APPROVAL");
    const approve = await approveRunRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/harness/runs/${String(created.id)}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "rejected", toolCallId: "route-del", reason: "route test rejection" }) }),
      ctx({ id: projectId, runId: String(created.id) }),
    );
    expect(approve.status).toBe(200);
    const body = await approve.json();
    expect(["FAILED", "PARTIALLY_COMPLETED"]).toContain(body.data.run.state);
    expect((await getStore().getProjectFiles(projectId)).some((file) => file.path === "notes.txt")).toBe(true);
  });
});
