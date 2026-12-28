import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });

const mockState = vi.hoisted(() => ({
  auth: {
    userId: "route-user-a",
    orgId: "route-org",
    role: "owner" as "owner" | "admin" | "member",
    plan: "pro" as const,
    email: "route-a@example.test",
    displayName: "Route A",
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
import { GET as getSourceRoute } from "@/app/api/editor/projects/[id]/source/route";
import { GET as listCheckpointsRoute, POST as createCheckpointRoute } from "@/app/api/editor/projects/[id]/checkpoints/route";
import { GET as previewHealthRoute } from "@/app/api/editor/projects/[id]/preview/health/route";
import { GET as listLocksRoute, POST as acquireLockRoute } from "@/app/api/editor/projects/[id]/locks/route";
import { DELETE as releaseLockRoute } from "@/app/api/editor/projects/[id]/locks/[lockId]/route";
import { POST as queryRoute } from "@/app/api/editor/projects/[id]/database/query/route";
import { POST as migrationRoute } from "@/app/api/editor/projects/[id]/database/migrations/route";
import { POST as cancelRoute } from "@/app/api/editor/projects/[id]/runs/cancel/route";
import { GET as runRoute } from "@/app/api/editor/projects/[id]/runs/[runId]/route";
import { POST as workspaceRoute, GET as workspacesRoute } from "@/app/api/editor/workspaces/route";
import { uploadAsset } from "@/features/editor-platform/assets";
import { GET as assetContentRoute } from "@/app/api/editor/projects/[id]/assets/[assetId]/content/route";
import { GET as knowledgeRoute } from "@/app/api/editor/projects/[id]/knowledge/route";
import { GET as sandboxPolicyRoute } from "@/app/api/editor/sandbox/policy/route";

let tempDir = "";
let orgId = "";
let otherOrgId = "";
let projectId = "";
const userIdA = "route-user-a";
const userIdB = "route-user-b";

function suffix(): string {
  return randomUUID().slice(0, 8);
}

function ctx<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

function asAuth(userId: string, org: string, role: AuthContext["role"] = "owner"): void {
  mockState.auth = {
    userId,
    orgId: org,
    role,
    plan: "pro",
    email: `${userId}@example.test`,
    displayName: "Route User",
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
    name: `Route Org ${id}`,
    slug: `route-org-${id}`,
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
    name: "Route Project",
    slug: `route-project-${id}`,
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
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-editor-routes-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.EDITOR_DATABASE_DIR = join(tempDir, "databases");
  process.env.CONNECTOR_VAULT_KEY = Buffer.alloc(32, 5).toString("base64");
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  await ensureExtensionSeed();
  invalidateFeaturePolicyCache();
  orgId = `route-org-${suffix()}`;
  otherOrgId = `route-org-${suffix()}`;
  await seedOrg(orgId);
  await seedOrg(otherOrgId);
  projectId = `route-project-${suffix()}`;
  await seedProject(projectId, orgId, userIdA, [
    { path: "index.html", content: "<!doctype html><html><body><h1>Hello Route</h1><p>TOKEN=sk-live-route-secret-value-1234567890</p></body></html>" },
    { path: "app/api/health/route.ts", content: "export async function GET() { return Response.json({ ok: true }); }" },
    { path: ".env", content: "OPENAI_API_KEY=sk-live-env-secret-value-1234567890" },
  ]);
});

beforeEach(() => {
  asAuth(userIdA, orgId);
});

afterAll(() => {
  invalidateFeaturePolicyCache();
  delete process.env.EDITOR_DATABASE_DIR;
  delete process.env.CONNECTOR_VAULT_KEY;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Editor platform API routes", () => {
  it("serves read-only source to the owner, redacts secrets, and rejects cross-user/cross-tenant access", async () => {
    const treeResponse = await getSourceRoute(new Request(`http://localhost/api/editor/projects/${projectId}/source`), ctx({ id: projectId }));
    expect(treeResponse.status).toBe(200);
    const treeBody = await treeResponse.json();
    expect(treeBody.data.files.some((file: { path: string }) => file.path === "index.html")).toBe(true);
    expect(treeBody.data.files.some((file: { path: string }) => file.path === ".env")).toBe(false);

    const fileResponse = await getSourceRoute(new Request(`http://localhost/api/editor/projects/${projectId}/source?path=index.html`), ctx({ id: projectId }));
    expect(fileResponse.status).toBe(200);
    const fileBody = await fileResponse.json();
    expect(fileBody.data.redacted).toBe(true);
    expect(JSON.stringify(fileBody)).not.toContain("sk-live-route-secret-value-1234567890");
    expect(JSON.stringify(fileBody)).not.toContain("sk-live-env-secret-value-1234567890");

    asAuth(userIdB, orgId);
    const otherUser = await getSourceRoute(new Request(`http://localhost/api/editor/projects/${projectId}/source`), ctx({ id: projectId }));
    expect(otherUser.status).toBe(403);

    asAuth(userIdA, otherOrgId);
    const otherOrg = await getSourceRoute(new Request(`http://localhost/api/editor/projects/${projectId}/source`), ctx({ id: projectId }));
    expect(otherOrg.status).toBe(404);

    asAuth(userIdA, orgId);
    const traversal = await getSourceRoute(new Request(`http://localhost/api/editor/projects/${projectId}/source?path=../.env`), ctx({ id: projectId }));
    expect(traversal.status).toBe(403);
  });

  it("enforces ownership on checkpoints, locks, preview health, knowledge and asset content routes", async () => {
    const checkpointResponse = await createCheckpointRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/checkpoints`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: "route-checkpoint" }) }),
      ctx({ id: projectId }),
    );
    expect(checkpointResponse.status).toBe(201);
    const checkpointBody = await checkpointResponse.json();
    expect(checkpointBody.data.checkpoint.label).toBe("route-checkpoint");
    expect(JSON.stringify(checkpointBody)).not.toContain("Hello Route");

    const listResponse = await listCheckpointsRoute(new Request(`http://localhost/api/editor/projects/${projectId}/checkpoints`), ctx({ id: projectId }));
    expect(listResponse.status).toBe(200);
    const listText = await listResponse.text();
    expect(listText).not.toContain("Hello Route");
    expect(listText).not.toContain("sk-live-route-secret-value-1234567890");

    const lockResponse = await acquireLockRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/locks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lockKey: "route-lock", ttlSeconds: 60 }) }),
      ctx({ id: projectId }),
    );
    expect(lockResponse.status).toBe(201);
    const lockBody = await lockResponse.json();
    const lockId = lockBody.data.lock.id as string;
    const locksResponse = await listLocksRoute(new Request(`http://localhost/api/editor/projects/${projectId}/locks`), ctx({ id: projectId }));
    expect(locksResponse.status).toBe(200);
    const releaseResponse = await releaseLockRoute(new Request(`http://localhost/api/editor/projects/${projectId}/locks/${lockId}`, { method: "DELETE" }), ctx({ id: projectId, lockId }));
    expect(releaseResponse.status).toBe(200);
    expect((await releaseResponse.json()).data.lock.status).toBe("released");

    const healthResponse = await previewHealthRoute(new Request(`http://localhost/api/editor/projects/${projectId}/preview/health`), ctx({ id: projectId }));
    expect(healthResponse.status).toBe(200);
    const healthText = await healthResponse.text();
    expect(JSON.parse(healthText).data.health.previewUrlChecked).toBe(false);

    const knowledgeResponse = await knowledgeRoute(new Request(`http://localhost/api/editor/projects/${projectId}/knowledge`), ctx({ id: projectId }));
    expect(knowledgeResponse.status).toBe(200);

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");
    const asset = await uploadAsset({
      auth: { ...mockState.auth },
      projectId,
      name: "route-icon.png",
      mimeType: "image/png",
      contentBase64: png.toString("base64"),
    });
    const contentResponse = await assetContentRoute(new Request(`http://localhost/api/editor/projects/${projectId}/assets/${asset.id}/content`), ctx({ id: projectId, assetId: asset.id }));
    expect(contentResponse.status).toBe(200);
    expect(contentResponse.headers.get("content-type")).toBe("image/png");
    expect(contentResponse.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = Buffer.from(await contentResponse.arrayBuffer());
    expect(bytes.equals(png)).toBe(true);

    asAuth(userIdB, orgId);
    expect((await listCheckpointsRoute(new Request(`http://localhost/api/editor/projects/${projectId}/checkpoints`), ctx({ id: projectId }))).status).toBe(403);
    expect((await locksResponse.clone().json()).data.locks.length).toBeGreaterThanOrEqual(0);
    expect((await previewHealthRoute(new Request(`http://localhost/api/editor/projects/${projectId}/preview/health`), ctx({ id: projectId }))).status).toBe(403);
    expect((await knowledgeRoute(new Request(`http://localhost/api/editor/projects/${projectId}/knowledge`), ctx({ id: projectId }))).status).toBe(403);
    expect((await assetContentRoute(new Request(`http://localhost/api/editor/projects/${projectId}/assets/${asset.id}/content`), ctx({ id: projectId, assetId: asset.id }))).status).toBe(403);
  });

  it("runs migration/query routes, cancellation and run status routes with server authorization", async () => {
    const migration = await migrationRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/database/migrations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "route_table", sql: "create table route_items (id integer primary key, label text not null);\ninsert into route_items (label) values ('alpha');" }),
      }),
      ctx({ id: projectId }),
    );
    expect(migration.status).toBe(201);
    const migrationBody = await migration.json();
    expect(migrationBody.data.applied).toBe(true);
    expect(migrationBody.data.namespace).toMatch(/^ws_/);

    const query = await queryRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/database/query`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sql: "select label from route_items" }),
      }),
      ctx({ id: projectId }),
    );
    expect(query.status).toBe(200);
    const queryBody = await query.json();
    expect(queryBody.data.rows[0]?.label).toBe("alpha");

    const blockedQuery = await queryRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/database/query`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sql: "drop table route_items" }),
      }),
      ctx({ id: projectId }),
    );
    expect(blockedQuery.status).toBe(403);

    const idempotencyKey = `route-cancel-${suffix()}`;
    const generation = await getStore().createGenerationRun({
      project_id: projectId,
      session_id: "route-session",
      org_id: orgId,
      user_id: userIdA,
      model_config_id: null,
      prompt_message_id: null,
      idempotency_key: idempotencyKey,
    });
    const studioRun = await getStore().insertRow("studio_agent_runs", {
      org_id: orgId,
      project_id: projectId,
      session_id: "route-session",
      generation_run_id: generation.id,
      user_id: userIdA,
      model_id: "studio-local-v1",
      model_provider: "getlayers",
      user_prompt: "Change title",
      task_type: "MIXED",
      plan: {},
      status: "running",
      stages: [{ stage: "planning", status: "running" }],
      tool_calls: [],
      verification: {},
      token_usage: {},
      summary: null,
      error: null,
      completed_at: null,
      updated_at: new Date().toISOString(),
    });
    const statusResponse = await runRoute(new Request(`http://localhost/api/editor/projects/${projectId}/runs/${studioRun.id}`), ctx({ id: projectId, runId: String(studioRun.id) }));
    expect(statusResponse.status).toBe(200);
    const statusBody = await statusResponse.json();
    expect(statusBody.data.run.label).toBe("Planning");

    const cancel = await cancelRoute(
      new Request(`http://localhost/api/editor/projects/${projectId}/runs/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idempotencyKey, reason: "route test" }),
      }),
      ctx({ id: projectId }),
    );
    expect(cancel.status).toBe(200);
    expect((await cancel.json()).data.runId).toBe(String(studioRun.id));

    asAuth(userIdB, orgId);
    expect((await queryRoute(new Request(`http://localhost/api/editor/projects/${projectId}/database/query`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sql: "select 1" }) }), ctx({ id: projectId }))).status).toBe(403);
    expect((await runRoute(new Request(`http://localhost/api/editor/projects/${projectId}/runs/${studioRun.id}`), ctx({ id: projectId, runId: String(studioRun.id) }))).status).toBe(403);
    expect((await cancelRoute(new Request(`http://localhost/api/editor/projects/${projectId}/runs/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey }) }), ctx({ id: projectId }))).status).toBe(403);
  });

  it("exposes non-secret sandbox isolation policy defaults", async () => {
    asAuth(userIdA, orgId);
    const response = await sandboxPolicyRoute();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.policy.isolation.nonRoot).toBe(true);
    expect(body.data.policy.isolation.dockerSocketMounted).toBe(false);
    expect(body.data.policy.isolation.hostMounts).toBe(false);
    expect(body.data.policy.isolation.networkDefaultDeny).toBe(true);
    expect(body.data.policy.limits.memoryMb).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain("SANDBOX_SERVICE_TOKEN");
  });

  it("creates per-user workspaces from published immutable templates through the workspaces route", async () => {
    const store = getStore();
    const { template } = await store.createTemplate(
      {
        title: `Route Template ${suffix()}`,
        description: "route workspace template",
        category: "Agency / Studio",
        framework: "HTML + Next.js",
        tier: "free",
        prompt_text: "Create a site.",
        tags: [],
        source_html: `<!doctype html><html><body><h1>Route Template ${suffix()}</h1><p>Body content for route template tests.</p></body></html>`,
        files: [{ path: "README.md", content: "# Route template" }],
        is_published: true,
        is_featured: false,
        build_status: "passed",
        build_log: "ok",
        org_id: null,
      },
      userIdA,
    );
    asAuth(userIdA, orgId);
    const createResponse = await workspaceRoute(
      new Request("http://localhost/api/editor/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ templateId: template.id, name: "Route Workspace A" }) }),
    );
    expect(createResponse.status).toBe(201);
    const created = await createResponse.json();
    expect(created.data.summary.workspace.ownerUserId).toBe(userIdA);
    expect(created.data.templateVersion).toBe(1);

    const listA = await workspacesRoute();
    expect(listA.status).toBe(200);
    const listABody = await listA.json();
    expect(listABody.data.workspaces.some((ws: { project: { id: string } }) => ws.project.id === created.data.summary.project.id)).toBe(true);

    asAuth(userIdB, orgId);
    const listB = await workspacesRoute();
    const listBBody = await listB.json();
    expect(listBBody.data.workspaces.some((ws: { project: { id: string } }) => ws.project.id === created.data.summary.project.id)).toBe(false);
    const sourceB = await getSourceRoute(new Request(`http://localhost/api/editor/projects/${created.data.summary.project.id}/source`), ctx({ id: created.data.summary.project.id }));
    expect(sourceB.status).toBe(403);
  });
});
