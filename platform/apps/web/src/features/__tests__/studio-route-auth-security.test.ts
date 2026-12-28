import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@getlayers/shared";

const authState = vi.hoisted(() => ({
  auth: null as AuthContext | null,
}));

vi.mock("@/lib/auth", () => ({
  requireAuthContext: async () => {
    if (!authState.auth) throw new Error("auth not configured in test");
    return authState.auth;
  },
}));

import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { DELETE, PATCH } from "@/app/api/projects/[id]/route";
import { POST as studioFeedback } from "@/app/api/studio/projects/[id]/feedback/route";

let tempDir = "";

function suffix(): string {
  return randomUUID().slice(0, 8);
}

async function createOrgAndProject(role: AuthContext["role"]): Promise<{ orgId: string; userId: string; projectId: string }> {
  const store = getStore();
  const orgId = `auth-org-${suffix()}`;
  const userId = `auth-user-${suffix()}`;
  const projectId = `auth-project-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id: orgId,
    clerk_org_id: null,
    name: "Auth Test Org",
    slug: `auth-${suffix()}`,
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
    name: "Role Test Project",
    slug: `role-test-${suffix()}`,
    description: "role test",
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
  authState.auth = {
    userId,
    orgId,
    role,
    plan: "pro",
    email: `${userId}@example.test`,
    displayName: "Role Tester",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
  return { orgId, userId, projectId };
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-studio-route-auth-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  await ensureExtensionSeed();
  invalidateFeaturePolicyCache();
});

beforeEach(() => {
  authState.auth = null;
});

afterAll(() => {
  invalidateFeaturePolicyCache();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Studio route authorization and feedback isolation", () => {
  it("blocks org members from archiving or deleting projects", async () => {
    const { projectId } = await createOrgAndProject("member");
    const ctx = { params: Promise.resolve({ id: projectId }) };
    const del = await DELETE(new Request(`http://localhost/api/projects/${projectId}`, { method: "DELETE" }), ctx);
    expect(del.status).toBe(403);
    const archive = await PATCH(
      new Request(`http://localhost/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "archived" }),
      }),
      ctx,
    );
    expect(archive.status).toBe(403);
    expect((await getStore().getProject(projectId))?.status).toBe("draft");

    authState.auth = { ...(authState.auth as AuthContext), role: "owner" };
    const deleted = await DELETE(new Request(`http://localhost/api/projects/${projectId}`, { method: "DELETE" }), ctx);
    expect(deleted.status).toBe(200);
    expect((await getStore().getProject(projectId))?.status).toBe("archived");
  });

  it("scopes studio_feedback rows to the authenticated user", async () => {
    const store = getStore();
    const { orgId, userId, projectId } = await createOrgAndProject("owner");
    const otherUserId = `auth-user-other-${suffix()}`;
    const run = await store.insertRow("generation_runs", {
      project_id: projectId,
      session_id: "role-test-session",
      org_id: orgId,
      user_id: userId,
      model_config_id: null,
      prompt_message_id: null,
      status: "succeeded",
      token_input: 0,
      token_output: 0,
      cost_estimate: 0,
      idempotency_key: null,
      error: null,
      finished_at: new Date().toISOString(),
    });
    const ctx = { params: Promise.resolve({ id: projectId }) };
    const first = await studioFeedback(
      new Request(`http://localhost/api/studio/projects/${projectId}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: String(run.id), rating: "good", reason: "first user" }),
      }),
      ctx,
    );
    expect(first.status).toBe(200);

    authState.auth = { ...(authState.auth as AuthContext), userId: otherUserId };
    const second = await studioFeedback(
      new Request(`http://localhost/api/studio/projects/${projectId}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: String(run.id), rating: "bad", reason: "second user" }),
      }),
      ctx,
    );
    expect(second.status).toBe(200);
    const rows = await store.list<Record<string, unknown>>("studio_feedback", { project_id: projectId, run_id: String(run.id) });
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.user_id === userId)?.reason).toBe("first user");
    expect(rows.find((row) => row.user_id === otherUserId)?.reason).toBe("second user");
  });
});
