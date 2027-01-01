import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ENV = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.LOCAL_DATA_FILE = `${base}/getlayers-gate2-routes-${process.pid}-${Date.now()}.json`;
  process.env.GATE2_ENABLED = "true";
  process.env.GATE2_KILL_SWITCH = "false";
  process.env.GATE2_HANDOFF_JWT_SECRET = "gate2-route-handoff-secret-0123456789abcdef";
  process.env.GATE2_S2S_HMAC_SECRET = "gate2-route-s2s-secret-0123456789abcdef";
  delete process.env.GATE2_S2S_HMAC_SECRET_PREVIOUS;
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  return { storeFile: process.env.LOCAL_DATA_FILE };
});

import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import { createGate2S2SHeaders, mintGate2HandoffToken } from "@/lib/studio/gate2-handoff";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

import { POST as exportRoute } from "@/app/api/internal/gate2/workspace/export/route";
import { POST as syncRoute } from "@/app/api/internal/gate2/workspace/sync/route";
import { POST as consumeRoute } from "@/app/api/internal/gate2/consume-jti/route";
import { POST as configRoute } from "@/app/api/internal/gate2/config/route";
import { POST as usageRoute } from "@/app/api/internal/gate2/usage/route";

let orgId = "";
let freeOrgId = "";
let userId = "";
let otherUserId = "";
let projectId = "";
let threadId = "";
let tempDir = "";

function id(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

function signed(url: string, payload: unknown, options: { protocol?: string; timestamp?: string; secret?: string } = {}): Request {
  const raw = JSON.stringify(payload);
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
  const headers = options.secret
    ? createGate2S2SHeaders(raw, { timestamp, secret: options.secret })
    : createGate2S2SHeaders(raw, { timestamp });
  if (options.protocol) headers["x-abhibhi-protocol-version"] = options.protocol;
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: raw,
  });
}

async function seedOrg(org: string, plan: "pro" | "free"): Promise<void> {
  const now = new Date().toISOString();
  await getStore().insertRow("organizations", {
    id: org,
    clerk_org_id: null,
    name: `Gate2 Org ${org}`,
    slug: org,
    plan,
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await getStore().materializeEntitlements(org, plan);
}

async function seedUser(user: string, org: string, role: "owner" | "member"): Promise<void> {
  const now = new Date().toISOString();
  await getStore().insertRow("profiles", {
    id: user,
    clerk_user_id: null,
    email: `${user}@example.test`,
    display_name: "Gate2 User",
    avatar_url: null,
    is_platform_admin: false,
    created_at: now,
    updated_at: now,
  });
  await getStore().insertRow("organization_members", {
    org_id: org,
    user_id: user,
    role,
    created_at: now,
  });
}

async function seedProject(project: string, org: string, owner: string): Promise<void> {
  const now = new Date().toISOString();
  await getStore().insertRow("projects", {
    id: project,
    org_id: org,
    template_id: null,
    name: "Gate2 Project",
    slug: project,
    description: "gate2",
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
  await getStore().insertRow("editor_workspaces", {
    org_id: org,
    project_id: project,
    owner_user_id: owner,
    template_id: null,
    template_version: null,
    template_snapshot_hash: null,
    status: "active",
    metadata: {},
    created_at: now,
    updated_at: now,
  });
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-gate2-routes-"));
  orgId = id("gate2-org");
  freeOrgId = id("gate2-free");
  userId = id("gate2-user");
  otherUserId = id("gate2-other");
  projectId = id("gate2-project");
  threadId = id("gate2-thread");
  await invalidateFeaturePolicyCache();
  await ensureAgentSeed();
  await seedOrg(orgId, "pro");
  await seedOrg(freeOrgId, "free");
  await seedUser(userId, orgId, "owner");
  await seedUser(otherUserId, orgId, "member");
  await seedProject(projectId, orgId, userId);
  const now = new Date().toISOString();
  for (const file of [
    { path: "src/index.ts", content: "export const ok = true;" },
    { path: ".env", content: "OPENAI_API_KEY=do-not-export" },
    { path: "credentials.json", content: "{\"secret\":\"do-not-export\"}" },
  ]) {
    await getStore().insertRow("project_files", {
      project_id: projectId,
      path: file.path,
      content: file.content,
      binary_key: null,
      version: 1,
      updated_by: userId,
      updated_at: now,
      created_at: now,
    });
  }
  // Seed admin template tables to prove Gate 2 export never reads/returns them.
  await getStore().insertRow("templates", {
    id: id("gate2-template"),
    slug: id("gate2-template-slug"),
    title: "Admin Template Secret",
    description: "TEMPLATE_SECRET_MARKER",
    category: "saas",
    tier: "free",
    framework: "nextjs",
    preview_image_url: null,
    is_published: true,
    created_at: now,
    updated_at: now,
  });
  await getStore().insertRow("template_files", {
    id: id("gate2-template-file"),
    template_id: "any",
    path: "template-only.ts",
    content: "TEMPLATE_SECRET_MARKER",
    created_at: now,
  });
});

afterAll(() => {
  invalidateFeaturePolicyCache();
  try {
    rmSync(ENV.storeFile, { force: true });
  } catch {
    // best effort
  }
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // best effort
  }
});

describe("Gate 2 internal S2S routes", () => {
  it("enforces protocol version, HMAC signature and timestamp skew before business logic", async () => {
    const identity = { userId, orgId, projectId, threadId };
    const unsupported = await exportRoute(signed("http://localhost/api/internal/gate2/workspace/export", identity, { protocol: "9" }));
    expect(unsupported.status).toBe(426);
    expect((await unsupported.json()).error.code).toBe("PROTOCOL_VERSION_UNSUPPORTED");

    const badSig = await exportRoute(signed("http://localhost/api/internal/gate2/workspace/export", identity, { secret: "wrong-secret-0123456789abcdefghijkl" }));
    expect(badSig.status).toBe(401);
    expect((await badSig.json()).error.code).toBe("AUTH_HMAC_INVALID");

    const skew = await exportRoute(
      signed("http://localhost/api/internal/gate2/workspace/export", identity, { timestamp: String(Math.floor(Date.now() / 1000) - 600) }),
    );
    expect(skew.status).toBe(401);
    expect((await skew.json()).error.code).toBe("AUTH_HMAC_CLOCK_SKEW");
  });

  it("exports only owned project files and never sensitive files or admin templates", async () => {
    const response = await exportRoute(
      signed("http://localhost/api/internal/gate2/workspace/export", {
        userId,
        orgId,
        projectId,
        threadId,
      }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.project).toMatchObject({ id: projectId });
    expect(body.data.files).toEqual([{ path: "src/index.ts", content: "export const ok = true;", version: 1 }]);
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("TEMPLATE_SECRET_MARKER");
    expect(raw).not.toContain("do-not-export");
    expect(raw).not.toContain("template-only.ts");
  });

  it("denies cross-user and cross-project IDOR reads with PROJECT_NOT_OWNED", async () => {
    const wrongUser = await exportRoute(
      signed("http://localhost/api/internal/gate2/workspace/export", {
        userId: otherUserId,
        orgId,
        projectId,
        threadId,
      }),
    );
    expect(wrongUser.status).toBe(403);
    expect((await wrongUser.json()).error.code).toBe("PROJECT_NOT_OWNED");

    const wrongProject = await exportRoute(
      signed("http://localhost/api/internal/gate2/workspace/export", {
        userId,
        orgId,
        projectId: id("missing-project"),
        threadId,
      }),
    );
    expect(wrongProject.status).toBe(403);
    expect((await wrongProject.json()).error.code).toBe("PROJECT_NOT_OWNED");
  });

  it("denies plan-ineligible orgs and kill switch flags", async () => {
    const freeOrgAdmin = id("gate2-free-user");
    await seedUser(freeOrgAdmin, freeOrgId, "owner");
    const freeProject = id("gate2-free-project");
    await seedProject(freeProject, freeOrgId, freeOrgAdmin);
    const response = await configRoute(
      signed("http://localhost/api/internal/gate2/config", {
        userId: freeOrgAdmin,
        orgId: freeOrgId,
        projectId: freeProject,
        threadId,
      }),
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("PLAN_NOT_ELIGIBLE");

    await getStore().setFeatureFlag("gate2_kill_switch", true, "test", null);
    try {
      const killed = await configRoute(
        signed("http://localhost/api/internal/gate2/config", { userId, orgId, projectId, threadId }),
      );
      expect(killed.status).toBe(503);
      expect((await killed.json()).error.code).toBe("KILL_SWITCH");
    } finally {
      await getStore().setFeatureFlag("gate2_kill_switch", false, "test", null);
    }
  });

  it("consumes a jti exactly once and rejects replay / expired handoff tokens", async () => {
    const jti = id("jti");
    const expiresAt = Math.floor(Date.now() / 1000) + 60;
    const payload = { jti, userId, orgId, projectId, threadId, expiresAt };
    const first = await consumeRoute(signed("http://localhost/api/internal/gate2/consume-jti", payload));
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.data.consumed).toBe(true);
    expect(firstBody.data.userId).toBe(userId);

    const replay = await consumeRoute(signed("http://localhost/api/internal/gate2/consume-jti", payload));
    expect(replay.status).toBe(401);
    expect((await replay.json()).error.code).toBe("AUTH_JTI_ALREADY_CONSUMED");

    const expired = await consumeRoute(
      signed("http://localhost/api/internal/gate2/consume-jti", {
        ...payload,
        jti: id("jti-exp"),
        expiresAt: Math.floor(Date.now() / 1000) - 5,
      }),
    );
    expect(expired.status).toBe(401);
    expect((await expired.json()).error.code).toBe("AUTH_JWT_EXPIRED");

    // The minted handoff JWT format is verified by the engine side; sanity
    // check the pinned claims here too.
    const token = mintGate2HandoffToken({ userId, orgId, projectId, threadId, jti: id("jti-mint") });
    expect(token.split(".")).toHaveLength(3);
  });

  it("validates workspace sync paths and records only safe deltas", async () => {
    const denied = await syncRoute(
      signed("http://localhost/api/internal/gate2/workspace/sync", {
        userId,
        orgId,
        projectId,
        threadId,
        files: [{ path: ".env", content: "SECRET=1" }],
        deletions: [],
      }),
    );
    expect(denied.status).toBe(400);
    expect((await denied.json()).error.message).toContain("not allowed");

    const ok = await syncRoute(
      signed("http://localhost/api/internal/gate2/workspace/sync", {
        userId,
        orgId,
        projectId,
        threadId,
        files: [{ path: "src/index.ts", content: "export const ok = 2;" }],
        deletions: [],
      }),
    );
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody.data.appliedCount).toBe(1);
    expect(okBody.data.applied).toEqual([{ path: "src/index.ts", op: "update_file" }]);
    const files = await getStore().getProjectFiles(projectId);
    expect(files.find((file) => file.path === "src/index.ts")?.content).toBe("export const ok = 2;");
  });

  it("meters usage idempotently by requestId and validates token totals", async () => {
    const requestId = id("run");
    const payload = {
      requestId,
      userId,
      orgId,
      projectId,
      threadId,
      model: "gpt-test",
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    };
    const first = await usageRoute(signed("http://localhost/api/internal/gate2/usage", payload));
    expect(first.status).toBe(200);
    expect((await first.json()).data).toMatchObject({ recorded: true, idempotent: false, requestId });

    const replay = await usageRoute(signed("http://localhost/api/internal/gate2/usage", payload));
    expect(replay.status).toBe(200);
    expect((await replay.json()).data).toMatchObject({ recorded: false, idempotent: true, requestId });

    const invalid = await usageRoute(
      signed("http://localhost/api/internal/gate2/usage", {
        ...payload,
        requestId: id("run-bad"),
        totalTokens: 10,
      }),
    );
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe("VALIDATION_ERROR");
  });
});
