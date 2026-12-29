import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@getlayers/shared";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const authState = vi.hoisted(() => ({ auth: null as AuthContext | null }));

vi.mock("@/lib/auth", () => ({
  requireAuthContext: async () => {
    if (!authState.auth) throw new Error("auth not configured in test");
    return authState.auth;
  },
  getAuthContext: async () => authState.auth,
  requireStrictAuthContext: async () => {
    if (!authState.auth) throw new Error("auth not configured in test");
    return authState.auth;
  },
  requirePlatformAdmin: async () => authState.auth,
  isClerkConfigured: () => false,
}));

import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { resolveStudioSession, ensureStudioSession } from "@/features/studio/session-bootstrap";
import { terminateEditorSession } from "@/features/agent/sessions";
import { GET as getProjectRoute } from "@/app/api/projects/[id]/route";
import { POST as previewUrlPostRoute } from "@/app/api/projects/[id]/preview-url/route";
import { POST as editStreamRoute } from "@/app/api/editor/projects/[id]/edit/stream/route";
import { GET as sourceRoute } from "@/app/api/editor/projects/[id]/source/route";
import { GET as checkpointsRoute, POST as checkpointPostRoute } from "@/app/api/editor/projects/[id]/checkpoints/route";
import { GET as checkpointDiffRoute } from "@/app/api/editor/projects/[id]/checkpoints/[checkpointId]/route";
import { POST as rollbackRoute } from "@/app/api/editor/projects/[id]/checkpoints/[checkpointId]/rollback/route";
import { GET as requirementsRoute } from "@/app/api/editor/projects/[id]/requirements/route";
import { GET as knowledgeGetRoute, POST as knowledgePostRoute } from "@/app/api/editor/projects/[id]/knowledge/route";
import { GET as assetsGetRoute, POST as assetPostRoute } from "@/app/api/editor/projects/[id]/assets/route";
import { DELETE as assetDeleteRoute } from "@/app/api/editor/projects/[id]/assets/[assetId]/route";
import { GET as assetContentRoute } from "@/app/api/editor/projects/[id]/assets/[assetId]/content/route";
import { GET as previewHealthRoute } from "@/app/api/editor/projects/[id]/preview/health/route";
import { POST as previewRefreshRoute } from "@/app/api/editor/projects/[id]/preview/refresh/route";
import { GET as locksGetRoute, POST as lockPostRoute } from "@/app/api/editor/projects/[id]/locks/route";
import { DELETE as lockDeleteRoute } from "@/app/api/editor/projects/[id]/locks/[lockId]/route";
import { POST as databaseConnectionPostRoute, GET as databaseConnectionGetRoute } from "@/app/api/editor/projects/[id]/database/connections/route";
import { POST as databaseConnectionVerifyRoute, DELETE as databaseConnectionDeleteRoute } from "@/app/api/editor/projects/[id]/database/connections/[connectionId]/route";
import { GET as migrationsGetRoute, POST as migrationPostRoute } from "@/app/api/editor/projects/[id]/database/migrations/route";
import { POST as queryPostRoute } from "@/app/api/editor/projects/[id]/database/query/route";
import { GET as filesRestoreGetRoute, POST as filesRestorePostRoute } from "@/app/api/projects/[id]/files/restore/route";
import { POST as createSessionRoute, GET as listSessionsRoute } from "@/app/api/editor/sessions/route";
import { GET as sessionStatusRoute } from "@/app/api/editor/sessions/[id]/status/route";
import { POST as terminateSessionRoute } from "@/app/api/editor/sessions/[id]/terminate/route";
import { GET as sessionGrantsRoute, POST as sessionGrantsPostRoute } from "@/app/api/editor/sessions/[id]/grants/route";
import { GET as tasksGetRoute, POST as tasksPostRoute } from "@/app/api/editor/agent/tasks/route";
import { GET as taskGetRoute } from "@/app/api/editor/agent/tasks/[id]/route";
import { GET as changesetsGetRoute } from "@/app/api/editor/changesets/route";
import { GET as changesetSummaryRoute } from "@/app/api/editor/changesets/[id]/summary/route";
import { GET as skillsGetRoute } from "@/app/api/studio/skills/route";
import { GET as promptsGetRoute } from "@/app/api/studio/prompts/route";
import { GET as connectorsGetRoute } from "@/app/api/studio/connectors/route";
import { GET as previewSessionsRoute, POST as previewSessionsPostRoute } from "@/app/api/editor/preview/sessions/route";
import { POST as terminalRequestRoute } from "@/app/api/editor/terminal/request/route";
import { GET as terminalGetRoute } from "@/app/api/editor/terminal/route";
import StudioIntegrationsPage from "@/app/studio/editor/[projectId]/integrations/page";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let tempDir = "";

function suffix(): string {
  return randomUUID().slice(0, 8);
}

function ctx<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

async function createOrg(plan: "free" | "pro" | "enterprise" = "enterprise"): Promise<string> {
  const store = getStore();
  const id = `editor-org-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id,
    clerk_org_id: null,
    name: `Editor Org ${id.slice(-4)}`,
    slug: `editor-${suffix()}`,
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
  const id = userId ?? `editor-user-${suffix()}`;
  return {
    userId: id,
    orgId,
    role: "owner",
    plan: "enterprise",
    email: `${id}@example.test`,
    displayName: "Editor Tester",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
}

async function createProject(orgId: string, userId: string): Promise<string> {
  const store = getStore();
  const id = `editor-project-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("projects", {
    id,
    org_id: orgId,
    template_id: null,
    name: "Editor Project",
    slug: `editor-${suffix()}`,
    description: "editor integration fixture",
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
  const files = [
    {
      path: "index.html",
      content: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Editor Start</title><link rel="stylesheet" href="styles.css"><script type="module" src="app.mjs"></script></head><body><header><nav><a href="#hero">Home</a></nav></header><main><section id="hero"><h1>Editor Start</h1><p>Original copy</p></section></main><footer><p>Footer note</p></footer></body></html>`,
    },
    { path: "styles.css", content: ":root{--bg:#ffffff;--ink:#111111;--accent:#10b981}\nbody{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,sans-serif}\n" },
    { path: "app.mjs", content: 'export const editor = "ready";\n' },
    { path: "site.json", content: JSON.stringify({ framework: "static", version: 1 }, null, 2) },
  ];
  for (const file of files) {
    const saved = await store.insertRow("project_files", {
      project_id: id,
      path: file.path,
      content: file.content,
      binary_key: null,
      version: 1,
      updated_by: userId,
      updated_at: now,
      created_at: now,
    });
    await store.insertRow("project_file_versions", {
      project_id: id,
      project_file_id: saved.id,
      path: file.path,
      content: file.content,
      version: 1,
      created_by_ai: false,
      prompt_message_id: null,
      created_by: userId,
      created_at: now,
    });
  }
  return id;
}

async function readSse(response: Response): Promise<Array<{ event: string; data: Record<string, unknown> }>> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n\n");
    while (idx >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const event = /^event:\s*(.+)$/m.exec(raw)?.[1] ?? "message";
      const dataLine = /^data:\s*(.+)$/m.exec(raw)?.[1] ?? "{}";
      try {
        events.push({ event, data: JSON.parse(dataLine) as Record<string, unknown> });
      } catch {
        // ignore malformed chunk
      }
      idx = buffer.indexOf("\n\n");
    }
  }
  return events;
}

function findComponentProps(node: unknown, name: string): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findComponentProps(child, name);
      if (found) return found;
    }
    return null;
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (typeof element.type === "function" && (element.type as { name?: string }).name === name) return element.props ?? null;
  if (element.props && typeof element.props === "object") {
    for (const value of Object.values(element.props)) {
      const found = findComponentProps(value, name);
      if (found) return found;
    }
  }
  return null;
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-editor-working-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  process.env.STUDIO_SANDBOX_AUTORECOVERY = "true";
  process.env.CONNECTOR_VAULT_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.EDITOR_DATABASE_DIR = join(tempDir, "databases");
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SANDBOX_SERVICE_URL;
  delete process.env.SANDBOX_SERVICE_TOKEN;
  delete process.env.PREVIEW_STREAM_PROVIDER_URL;
  delete process.env.PREVIEW_STREAM_PROVIDER_TOKEN;
  delete process.env.AGENT_TERMINAL_RUNNER_URL;
  delete process.env.AGENT_TERMINAL_RUNNER_TOKEN;
  await ensureExtensionSeed();
  await ensureAgentSeed();
  invalidateFeaturePolicyCache();
});

beforeEach(() => {
  authState.auth = null;
});

afterAll(() => {
  invalidateFeaturePolicyCache();
  delete process.env.CONNECTOR_VAULT_KEY;
  delete process.env.EDITOR_DATABASE_DIR;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 });
});

describe("Editor surfaces end-to-end wiring", () => {
  it("keeps one session per project, preserves the TERMINATED state, and only creates a new session explicitly", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    authState.auth = auth;
    const projectId = await createProject(orgId, auth.userId);

    const [first, second] = await Promise.all([resolveStudioSession(auth, projectId), resolveStudioSession(auth, projectId)]);
    expect(first.id).toBe(second.id);
    expect(first.status).toBe("ACTIVE");
    const sessions = await getStore().list<Record<string, unknown>>("editor_sessions", { org_id: orgId, project_id: projectId, user_id: auth.userId });
    expect(sessions).toHaveLength(1);

    const terminated = await terminateEditorSession({ auth, sessionId: first.id, reason: "done" });
    expect(terminated.status).toBe("TERMINATED");
    const afterTerminate = await resolveStudioSession(auth, projectId);
    expect(afterTerminate.id).toBe(first.id);
    expect(afterTerminate.status).toBe("TERMINATED");
    const terminatedCount = await getStore().list<Record<string, unknown>>("editor_sessions", { org_id: orgId, project_id: projectId, user_id: auth.userId });
    expect(terminatedCount).toHaveLength(1);

    const explicitNew = await ensureStudioSession(auth, projectId);
    expect(explicitNew.id).not.toBe(first.id);
    expect(explicitNew.status).toBe("ACTIVE");
    const resolvedAfterNew = await resolveStudioSession(auth, projectId);
    expect(resolvedAfterNew.id).toBe(explicitNew.id);
  });

  it("renders integrations with the sidebar-selected tab and lists available skills without admin permission", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    authState.auth = auth;
    const projectId = await createProject(orgId, auth.userId);

    const element = await StudioIntegrationsPage({ params: Promise.resolve({ projectId }), searchParams: Promise.resolve({ tab: "mcp" }) });
    const grantsProps = findComponentProps(element, "StudioGrantsPanel");
    expect(grantsProps).toBeTruthy();
    expect(grantsProps?.initialTab).toBe("mcp");

    const skillsResponse = await skillsGetRoute(new Request("http://localhost/api/studio/skills?available=1"));
    expect(skillsResponse.status).toBe(200);
    const skillsBody = (await skillsResponse.json()) as { data: { skills: unknown[] } };
    expect(Array.isArray(skillsBody.data.skills)).toBe(true);
  });

  it("runs the classic Studio UI workflow through real route handlers (load -> SSE edit -> panels -> versions -> preview)", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    authState.auth = auth;
    const projectId = await createProject(orgId, auth.userId);
    const projectCtx = ctx({ id: projectId });

    // Initial page payload.
    const projectResponse = await getProjectRoute(new Request(`http://localhost/api/projects/${projectId}`), projectCtx);
    expect(projectResponse.status).toBe(200);
    const projectBody = (await projectResponse.json()) as { data: { files: Array<{ path: string }>; models: Array<{ displayName: string }>; previewUrl: string; workspace: Record<string, unknown> } };
    expect(projectBody.data.files.some((file) => file.path === "index.html")).toBe(true);
    expect(projectBody.data.files.every((file) => !("content" in file))).toBe(true);
    expect(projectBody.data.models.some((model) => model.displayName === "Studio Local Engine")).toBe(true);
    expect(projectBody.data.previewUrl).toContain("/preview/");
    expect(projectBody.data.workspace).toBeTruthy();

    const previewUrlResponse = await previewUrlPostRoute(new Request(`http://localhost/api/projects/${projectId}/preview-url`, { method: "POST" }), projectCtx);
    expect(previewUrlResponse.status).toBe(200);
    expect(JSON.stringify(await previewUrlResponse.json())).toContain("/preview/");

    // Chat edit via SSE stream.
    const streamResponse = await editStreamRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/edit/stream`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "Change the title to Editor Flow", idempotencyKey: `editor-flow-${suffix()}-0001` }),
      }),
      projectCtx,
    );
    expect(streamResponse.status).toBe(200);
    const events = await readSse(streamResponse);
    expect(events.some((event) => event.event === "status")).toBe(true);
    const resultEvent = events.find((event) => event.event === "result");
    expect(resultEvent).toBeTruthy();
    expect(events.some((event) => event.event === "done")).toBe(true);
    expect((resultEvent!.data.agent as { status?: string } | undefined)?.status).toBe("succeeded");
    const changed = (resultEvent!.data.changed as Array<{ path: string }> | undefined) ?? [];
    expect(changed.some((change) => change.path === "index.html")).toBe(true);
    const filesAfterEdit = await getStore().getProjectFiles(projectId);
    const htmlAfterEdit = filesAfterEdit.find((file) => file.path === "index.html")?.content ?? "";
    expect(htmlAfterEdit).toContain("<title>Editor Flow</title>");

    // Right-pane tabs: source, tasks/requirements, knowledge, assets, preview, locks, checkpoints.
    const sourceTree = await sourceRoute(new Request(`http://localhost/api/editor/projects/${projectId}/source`), projectCtx);
    expect(sourceTree.status).toBe(200);
    const sourceTreeBody = (await sourceTree.json()) as { data: { files: Array<{ path: string; changed: boolean }> } };
    expect(sourceTreeBody.data.files.some((file) => file.path === "index.html")).toBe(true);
    const sourceFile = await sourceRoute(new Request(`http://localhost/api/editor/projects/${projectId}/source?path=index.html&startLine=1&endLine=5`), projectCtx);
    expect(sourceFile.status).toBe(200);
    expect(JSON.stringify(await sourceFile.json())).toContain("Editor Flow");
    const sourceSearch = await sourceRoute(new Request(`http://localhost/api/editor/projects/${projectId}/source?q=Editor%20Flow`), projectCtx);
    expect(sourceSearch.status).toBe(200);
    expect(JSON.stringify(await sourceSearch.json())).toContain("index.html");

    const requirementsResponse = await requirementsRoute(new Request(`http://localhost/api/editor/projects/${projectId}/requirements`), projectCtx);
    expect(requirementsResponse.status).toBe(200);
    const requirementsBody = (await requirementsResponse.json()) as { data: { requirements: Array<{ description: string; passed: boolean }> } };
    expect(requirementsBody.data.requirements.length).toBeGreaterThan(0);
    expect(requirementsBody.data.requirements.some((requirement) => requirement.passed)).toBe(true);

    const knowledgePost = await knowledgePostRoute(new Request(`http://localhost/api/editor/projects/${projectId}/knowledge`, { method: "POST" }), projectCtx);
    expect(knowledgePost.status).toBe(200);
    const knowledgeGet = await knowledgeGetRoute(new Request(`http://localhost/api/editor/projects/${projectId}/knowledge`), projectCtx);
    expect(knowledgeGet.status).toBe(200);
    const knowledgeJson = (await knowledgeGet.json()) as { data: { knowledge: { stale: boolean; knowledge: { repository: { fileCount: number }; designTokens: Record<string, string> } } } };
    expect(knowledgeJson.data.knowledge.stale).toBe(false);
    expect(knowledgeJson.data.knowledge.knowledge.repository.fileCount).toBeGreaterThanOrEqual(4);
    expect(Object.keys(knowledgeJson.data.knowledge.knowledge.designTokens).length).toBeGreaterThan(0);

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const assetUpload = await assetPostRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/assets`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "logo.png", path: "assets/logo.png", mimeType: "image/png", contentBase64: png.toString("base64") }),
      }),
      projectCtx,
    );
    expect(assetUpload.status).toBe(201);
    const assetBody = (await assetUpload.json()) as { data: { asset: { id: string } } };
    const assetId = assetBody.data.asset.id;
    const assetsList = await assetsGetRoute(new Request(`http://localhost/api/editor/projects/${projectId}/assets`), projectCtx);
    expect(JSON.stringify(await assetsList.json())).toContain("assets/logo.png");
    const assetContent = await assetContentRoute(new Request(`http://localhost/api/editor/projects/${projectId}/assets/${assetId}/content`), ctx({ id: projectId, assetId }));
    expect(assetContent.status).toBe(200);
    expect(assetContent.headers.get("content-type")).toBe("image/png");
    const assetDelete = await assetDeleteRoute(new Request(`http://localhost/api/editor/projects/${projectId}/assets/${assetId}`, { method: "DELETE" }), ctx({ id: projectId, assetId }));
    expect(assetDelete.status).toBe(200);

    const health = await previewHealthRoute(new Request(`http://localhost/api/editor/projects/${projectId}/preview/health`), projectCtx);
    expect(health.status).toBe(200);
    const refresh = await previewRefreshRoute(new Request(`http://localhost/api/editor/projects/${projectId}/preview/refresh`, { method: "POST" }), projectCtx);
    expect(refresh.status).toBe(200);
    const refreshBody = (await refresh.json()) as { data: { signedPreview: { url: string }; versionConfirmed: boolean } };
    expect(refreshBody.data.signedPreview.url).toContain("/preview/");
    expect(refreshBody.data.versionConfirmed).toBe(true);
    
    const lockAcquire = await lockPostRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/locks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lockKey: "workspace", taskType: "manual", ttlSeconds: 60 }) }),
      projectCtx,
    );
    expect(lockAcquire.status).toBe(201);
    const lockBody = (await lockAcquire.json()) as { data: { lock: { id: string } } };
    const lockId = lockBody.data.lock.id;
    const locksList = await locksGetRoute(new Request(`http://localhost/api/editor/projects/${projectId}/locks`), projectCtx);
    expect(JSON.stringify(await locksList.json())).toContain(lockId);
    const lockRelease = await lockDeleteRoute(new Request(`http://localhost/api/editor/projects/${projectId}/locks/${lockId}`, { method: "DELETE" }), ctx({ id: projectId, lockId }));
    expect(lockRelease.status).toBe(200);

    // Version history: list -> restore older version -> checkpoint diff/rollback.
    const versionsResponse = await filesRestoreGetRoute(new Request(`http://localhost/api/projects/${projectId}/files/restore?path=index.html`), projectCtx);
    expect(versionsResponse.status).toBe(200);
    const versionsBody = (await versionsResponse.json()) as { data: { versions: Array<{ id: string; version: number }> } };
    expect(versionsBody.data.versions.length).toBeGreaterThanOrEqual(2);
    const older = versionsBody.data.versions[versionsBody.data.versions.length - 1]!;
    const restoreResponse = await filesRestorePostRoute(
      new Request(`http://localhost/api/projects/${projectId}/files/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: older.id }) }),
      projectCtx,
    );
    expect(restoreResponse.status).toBe(200);
    expect((await getStore().getProjectFiles(projectId)).find((file) => file.path === "index.html")?.content).toContain("<title>Editor Start</title>");

    const checkpointCreate = await checkpointPostRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/checkpoints`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: "editor-checkpoint" }) }),
      projectCtx,
    );
    expect(checkpointCreate.status).toBe(201);
    const checkpointBody = (await checkpointCreate.json()) as { data: { checkpoint: { id: string } } };
    const checkpointId = checkpointBody.data.checkpoint.id;
    const checkpointsList = await checkpointsRoute(new Request(`http://localhost/api/editor/projects/${projectId}/checkpoints?limit=25`), projectCtx);
    expect(JSON.stringify(await checkpointsList.json())).toContain("editor-checkpoint");
    const checkpointDiff = await checkpointDiffRoute(new Request(`http://localhost/api/editor/projects/${projectId}/checkpoints/${checkpointId}`), ctx({ id: projectId, checkpointId }));
    expect(checkpointDiff.status).toBe(200);
    const rollback = await rollbackRoute(new Request(`http://localhost/api/editor/projects/${projectId}/checkpoints/${checkpointId}/rollback`, { method: "POST" }), ctx({ id: projectId, checkpointId }));
    expect(rollback.status).toBe(200);

    // Database tab workflow: encrypted connection + isolated migration + read query.
    const dbConnection = await databaseConnectionPostRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/database/connections`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Workspace DB", provider: "sqlite", credentials: "workspace-isolated" }) }),
      projectCtx,
    );
    expect(dbConnection.status).toBe(201);
    const dbConnectionBody = (await dbConnection.json()) as { data: { connection: { id: string } } };
    const connectionId = dbConnectionBody.data.connection.id;
    const dbList = await databaseConnectionGetRoute(new Request(`http://localhost/api/editor/projects/${projectId}/database/connections`), projectCtx);
    expect(JSON.stringify(await dbList.json())).not.toContain("workspace-isolated");
    const dbVerify = await databaseConnectionVerifyRoute(new Request(`http://localhost/api/editor/projects/${projectId}/database/connections/${connectionId}`, { method: "POST" }), ctx({ id: projectId, connectionId }));
    expect(dbVerify.status).toBe(200);
    const dbDelete = await databaseConnectionDeleteRoute(new Request(`http://localhost/api/editor/projects/${projectId}/database/connections/${connectionId}`, { method: "DELETE" }), ctx({ id: projectId, connectionId }));
    expect(dbDelete.status).toBe(200);
    const migration = await migrationPostRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/database/migrations`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "todos", sql: "create table todos (id integer primary key, title text not null); insert into todos (title) values ('first');" }) }),
      projectCtx,
    );
    expect(migration.status).toBe(201);
    const migrationsList = await migrationsGetRoute(new Request(`http://localhost/api/editor/projects/${projectId}/database/migrations`), projectCtx);
    expect(JSON.stringify(await migrationsList.json())).toContain("todos");
    const query = await queryPostRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/database/query`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sql: "select title from todos" }) }),
      projectCtx,
    );
    expect(query.status).toBe(200);
    expect(JSON.stringify(await query.json())).toContain("first");
  });

  it("runs the secondary editor APIs: sessions, tasks, changesets, grants, skills/prompts/connectors, preview/terminal fail-closed", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    authState.auth = auth;
    const projectId = await createProject(orgId, auth.userId);
    const projectCtx = ctx({ id: projectId });

    const sessionResponse = await createSessionRoute(new Request("http://localhost/api/editor/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId }) }));
    expect(sessionResponse.status).toBe(201);
    const sessionBody = (await sessionResponse.json()) as { data: { session: { id: string; status: string; workspaceId: string; workspaceStatus: string } } };
    const session = sessionBody.data.session;
    expect(session.status).toBe("ACTIVE");
    expect(session.workspaceId).toBeTruthy();

    const statusResponse = await sessionStatusRoute(new Request(`http://localhost/api/editor/sessions/${session.id}/status`), ctx({ id: session.id }));
    expect(statusResponse.status).toBe(200);
    expect((await statusResponse.json()).data.session.status).toBe("ACTIVE");
    const listSessions = await listSessionsRoute();
    expect(listSessions.status).toBe(200);
    expect(JSON.stringify(await listSessions.json())).toContain(session.id);

    const grantsResponse = await sessionGrantsRoute(new Request(`http://localhost/api/editor/sessions/${session.id}/grants`), ctx({ id: session.id }));
    expect(grantsResponse.status).toBe(200);
    const grantsJson = (await grantsResponse.json()) as { data: { connectorGrants: unknown[]; mcpGrants: unknown[]; skills: unknown[]; mcpConnections: unknown[] } };
    expect(Array.isArray(grantsJson.data.skills)).toBe(true);

    const taskResponse = await tasksPostRoute(
      new Request("http://localhost/api/editor/agent/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: session.id, prompt: "Add a contact form to the home page" }) }),
    );
    expect(taskResponse.status).toBe(201);
    const taskBody = (await taskResponse.json()) as { data: { task: { id: string; state: string; changeset?: { id: string; changesetStatus: string } } } };
    expect(taskBody.data.task.state).toBe("COMPLETED");
    expect(taskBody.data.task.changeset?.changesetStatus).toBe("committed");
    const taskGet = await taskGetRoute(new Request(`http://localhost/api/editor/agent/tasks/${taskBody.data.task.id}`), ctx({ id: taskBody.data.task.id }));
    expect(taskGet.status).toBe(200);
    const tasksList = await tasksGetRoute(new Request(`http://localhost/api/editor/agent/tasks?sessionId=${session.id}`));
    expect(JSON.stringify(await tasksList.json())).toContain(taskBody.data.task.id);
    const changesetsResponse = await changesetsGetRoute(new Request(`http://localhost/api/editor/changesets?projectId=${projectId}`));
    expect(changesetsResponse.status).toBe(200);
    expect(JSON.stringify(await changesetsResponse.json())).toContain(taskBody.data.task.changeset!.id);
    const summaryResponse = await changesetSummaryRoute(new Request(`http://localhost/api/editor/changesets/${taskBody.data.task.changeset!.id}/summary`), ctx({ id: taskBody.data.task.changeset!.id }));
    expect(summaryResponse.status).toBe(200);
    expect(JSON.stringify(await summaryResponse.json())).not.toContain("useState");

    const skillsResponse = await skillsGetRoute(new Request(`http://localhost/api/studio/skills?sessionId=${session.id}`));
    expect(skillsResponse.status).toBe(200);
    const promptsResponse = await promptsGetRoute();
    expect(promptsResponse.status).toBe(200);
    const connectorsResponse = await connectorsGetRoute(new Request(`http://localhost/api/studio/connectors?sessionId=${session.id}`));
    expect(connectorsResponse.status).toBe(200);
    expect(Array.isArray(((await connectorsResponse.json()) as { data: { catalog: unknown[] } }).data.catalog)).toBe(true);

    // Preview pane fails closed with PREVIEW_NOT_CONFIGURED when remote provider is absent.
    const previewResponse = await previewSessionsPostRoute(
      new Request("http://localhost/api/editor/preview/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ editorSessionId: session.id, viewport: "desktop" }) }),
    );
    expect(previewResponse.status).toBe(503);
    expect(JSON.stringify(await previewResponse.json())).toContain("PREVIEW_NOT_CONFIGURED");
    const previewList = await previewSessionsRoute(new Request(`http://localhost/api/editor/preview/sessions?editorSessionId=${session.id}`));
    expect(previewList.status).toBe(200);

    // Terminal panel request fails closed honestly (no fake success).
    const terminalRequest = await terminalRequestRoute(
      new Request("http://localhost/api/editor/terminal/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          editorSessionId: session.id,
          workspaceId: session.workspaceId,
          projectId,
          operationCategory: "test",
          executable: "npm",
          args: ["test"],
          cwd: "/workspace",
          envProfile: "sandbox",
          policyProfile: "unit_testing",
        }),
      }),
    );
    expect(terminalRequest.status).toBe(503);
    const terminalText = JSON.stringify(await terminalRequest.json());
    expect(terminalText).toContain("TERMINAL_NOT_CONFIGURED");
    expect(terminalText).not.toMatch(/succeeded!/i);
    const terminalList = await terminalGetRoute(new Request(`http://localhost/api/editor/terminal?editorSessionId=${session.id}`));
    expect(terminalList.status).toBe(200);

    // Terminate from the toolbar, then the explicit new-session button works.
    const terminate = await terminateSessionRoute(new Request(`http://localhost/api/editor/sessions/${session.id}/terminate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "toolbar test" }) }), ctx({ id: session.id }));
    expect(terminate.status).toBe(200);
    expect((await terminate.json()).data.session.status).toBe("TERMINATED");
    expect((await resolveStudioSession(auth, projectId)).status).toBe("TERMINATED");
    const newSession = await createSessionRoute(new Request("http://localhost/api/editor/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId }) }));
    expect(newSession.status).toBe(201);
    expect((await newSession.json()).data.session.status).toBe("ACTIVE");
  });
});
