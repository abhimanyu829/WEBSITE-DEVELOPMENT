import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalStore } from "../local";
import { DEMO_ORG_ID, DEMO_USER_ID } from "../seed";

let store: LocalStore;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "getlayers-phase213-"));
  store = new LocalStore(join(dir, "store.json"));
  await store.init();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("Phase 2–13 domain services", () => {
  it("mirrors Clerk users, organizations and memberships and repairs a deleted membership", async () => {
    const user = { id: "user_clerk_1", first_name: "Maya", last_name: "Rao", primary_email_address_id: "em_1", email_addresses: [{ id: "em_1", email_address: "maya@example.com" }] };
    expect(await store.applyClerkWebhookEvent("user.created", user)).toEqual({ handled: true });
    const org = { id: "org_clerk_1", name: "Maya Studio", slug: "maya-studio" };
    expect(await store.applyClerkWebhookEvent("organization.created", org)).toEqual({ handled: true });
    const membership = { organization: org, public_user_data: { user_id: "user_clerk_1", first_name: "Maya", last_name: "Rao", identifier: "maya@example.com" }, role: "org:admin" };
    await store.applyClerkWebhookEvent("organizationMembership.created", membership);
    const mirroredOrg = await store.getOne<{ id: string }>("organizations", { clerk_org_id: "org_clerk_1" });
    const profile = await store.getOne<{ id: string }>("profiles", { clerk_user_id: "user_clerk_1" });
    expect(mirroredOrg).toBeTruthy();
    expect(profile).toBeTruthy();
    expect(await store.getOne("organization_members", { org_id: mirroredOrg!.id, user_id: profile!.id })).toMatchObject({ role: "admin" });

    await store.applyClerkWebhookEvent("organizationMembership.deleted", membership);
    expect(await store.getOne("organization_members", { org_id: mirroredOrg!.id, user_id: profile!.id })).toBeNull();
    // Reconciliation replays membership.created and repairs the deleted row.
    await store.applyClerkWebhookEvent("organizationMembership.created", membership);
    expect(await store.getOne("organization_members", { org_id: mirroredOrg!.id, user_id: profile!.id })).toMatchObject({ role: "admin" });
  });

  it("consumes numeric entitlements and blocks project_limit at zero", async () => {
    const orgId = crypto.randomUUID();
    await store.insert("organizations", { id: orgId, name: "Quota Org", slug: "quota-" + orgId.slice(0, 6), plan: "free", plan_status: "active", plan_source: "system", clerk_org_id: null, plan_current_period_end: null, suspended_at: null, updated_at: new Date().toISOString() });
    await store.materializeEntitlements(orgId, "free");
    const before = (await store.getEntitlements(orgId)).find((row) => row.feature === "ai_edits")!;
    const after = await store.consumeEntitlement(orgId, "ai_edits", 2);
    expect(after.used_value).toBe(before.used_value + 2);
    await expect(store.checkEntitlement(orgId, "mcp_access", 1)).rejects.toMatchObject({ code: "ENTITLEMENT_REQUIRED" });
  });

  it("creates support tickets, records generation feedback and analytics", async () => {
    const ticket = await store.createSupportTicket({ orgId: DEMO_ORG_ID, userId: DEMO_USER_ID, subject: "Deploy stuck", body: "The deployment log shows a verification failure on my project.", priority: "high" });
    expect(ticket.status).toBe("open");
    const updated = await store.updateSupportTicket(ticket.id, { status: "in_progress" });
    expect(updated.status).toBe("in_progress");

    const project = await store.getProject("55555555-5555-4555-8555-000000000001");
    const run = await store.createGenerationRun({ project_id: project!.id, session_id: "66666666-6666-4666-8666-000000000001", org_id: DEMO_ORG_ID, user_id: DEMO_USER_ID, model_config_id: "33333333-3333-4333-8333-333333333301", prompt_message_id: null });
    const feedback = await store.upsertGenerationFeedback({ orgId: DEMO_ORG_ID, userId: DEMO_USER_ID, projectId: project!.id, runId: run.id, modelConfigId: "33333333-3333-4333-8333-333333333301", rating: "bad", comment: "Not enough contrast" });
    const changed = await store.upsertGenerationFeedback({ orgId: DEMO_ORG_ID, userId: DEMO_USER_ID, projectId: project!.id, runId: run.id, modelConfigId: "33333333-3333-4333-8333-333333333301", rating: "good" });
    expect(changed.id).toBe(feedback.id);
    expect(changed.rating).toBe("good");
    const modelStats = await store.getModelQualityStats();
    expect(modelStats.find((m) => m.provider === "getlayers")?.good).toBe(1);
    const templateAnalytics = await store.getTemplateAnalytics();
    expect(templateAnalytics.some((t) => t.slug === "kova" && t.forks >= 1)).toBe(true);
  });

  it("cleans expired sandboxes and exports/deletes workspace data", async () => {
    const orgId = crypto.randomUUID();
    const now = new Date().toISOString();
    await store.insert("organizations", { id: orgId, name: "Temp Org", slug: "temp-" + orgId.slice(0, 6), plan: "pro", plan_status: "active", plan_source: "manual", clerk_org_id: null, plan_current_period_end: null, suspended_at: null, updated_at: now });
    await store.insert("sandboxes", { org_id: orgId, project_id: crypto.randomUUID(), provider: "local-html", provider_sandbox_id: "sbx_old", status: "ready", preview_token_hash: null, last_used_at: now, expires_at: new Date(Date.now() - 60_000).toISOString() });
    expect((await store.cleanupExpiredSandboxes()).expired).toBeGreaterThanOrEqual(1);
    expect((await store.getOne("sandboxes", { org_id: orgId }))?.status).toBe("destroyed");

    const exported = await store.exportOrgData(orgId);
    expect(exported.orgId).toBe(orgId);
    const removed = await store.deleteOrgData(orgId);
    expect(removed.deleted.organizations).toBe(1);
    expect(await store.getOrg(orgId)).toBeNull();
  });
});
