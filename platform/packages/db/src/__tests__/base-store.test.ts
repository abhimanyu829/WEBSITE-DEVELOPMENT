import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectRow, TemplateRow } from "@getlayers/shared";
import { LocalStore } from "../local";
import { DEMO_ORG_ID, DEMO_USER_ID } from "../seed";

let store: LocalStore;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "getlayers-db-test-"));
  store = new LocalStore(join(dir, "store.json"));
  await store.init();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("BaseStore domain rules", () => {
  it("seeds an entitled Pro workspace, templates, models and a demo project", async () => {
    const org = await store.requireOrg(DEMO_ORG_ID);
    expect(org.plan).toBe("pro");
    const templates = await store.listTemplates({ publishedOnly: true });
    expect(templates.length).toBeGreaterThanOrEqual(6);
    const models = await store.availableModelsForPlan("pro");
    expect(models.map((m) => m.provider)).toContain("getlayers");
    const entitlements = await store.getEntitlements(DEMO_ORG_ID);
    expect(entitlements.find((e) => e.feature === "ai_edits")?.limit_value).toBe(1000);
    expect(entitlements.find((e) => e.feature === "project_limit")?.used_value).toBe(1);
  });

  it("forks a template, versions files and rejects traversal operations", async () => {
    const templates = await store.listTemplates({ publishedOnly: true });
    const kova = templates.find((t) => t.slug === "kova")!;
    const project: ProjectRow = await store.createProjectFromTemplate({ orgId: DEMO_ORG_ID, userId: DEMO_USER_ID, templateId: kova.id, name: "Test Remix" });
    const files = await store.getProjectFiles(project.id);
    expect(files.some((f) => f.path === "index.html")).toBe(true);

    const result = await store.applyFileOperations({
      orgId: DEMO_ORG_ID,
      projectId: project.id,
      userId: DEMO_USER_ID,
      promptMessageId: null,
      createdByAi: true,
      operations: [{ op: "replace_in_file", path: "index.html", search: "--accent:#0b0bf7;", replace: "--accent:#10b981;", summary: "Emerald accent" }],
    });
    expect(result.changed).toHaveLength(1);
    expect(result.files.find((f) => f.path === "index.html")?.version).toBe(2);
    const versions = await store.listFileVersions(project.id, "index.html");
    expect(versions.length).toBe(2);
    expect(versions.some((v) => v.created_by_ai)).toBe(true);

    await expect(
      store.applyFileOperations({
        orgId: DEMO_ORG_ID,
        projectId: project.id,
        userId: DEMO_USER_ID,
        promptMessageId: null,
        createdByAi: true,
        operations: [{ op: "create_file", path: "../escape.html", content: "nope" }],
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      store.applyFileOperations({
        orgId: DEMO_ORG_ID,
        projectId: project.id,
        userId: DEMO_USER_ID,
        promptMessageId: null,
        createdByAi: true,
        operations: [{ op: "delete_file", path: "index.html" }],
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Restore the first version and verify a new version is appended.
    const original = versions.find((v) => !v.created_by_ai)!;
    const restored = await store.restoreFileVersion({ orgId: DEMO_ORG_ID, projectId: project.id, versionId: original.id, userId: DEMO_USER_ID });
    expect(restored.content).toContain("--accent:#0b0bf7;");
    expect(restored.version).toBe(3);
  });

  it("enforces template tier gating for Free workspaces", async () => {
    const orgId = crypto.randomUUID();
    const now = new Date().toISOString();
    await store.insert("organizations", { id: orgId, name: "Free Org", slug: "free-org-" + orgId.slice(0, 6), plan: "free", plan_status: "active", plan_source: "system", clerk_org_id: null, plan_current_period_end: null, suspended_at: null, updated_at: now });
    await store.materializeEntitlements(orgId, "free");
    const relay = await store.getTemplateBySlug("relay");
    expect(relay?.tier).toBe("pro");
    await expect(store.createProjectFromTemplate({ orgId, userId: null, templateId: relay!.id })).rejects.toMatchObject({ code: "ENTITLEMENT_REQUIRED" });
  });

  it("creates hashed MCP keys, resolves them, and revokes them", async () => {
    const { key, record } = await store.createMcpApiKey(DEMO_ORG_ID, DEMO_USER_ID, "Vitest agent");
    expect(key.startsWith("gl_mcp_")).toBe(true);
    expect(record.key_hash).not.toBe(key);
    const resolved = await store.resolveMcpApiKey(key);
    expect(resolved?.org.id).toBe(DEMO_ORG_ID);
    expect(resolved?.plan).toBe("pro");
    await store.revokeMcpApiKey(record.id, DEMO_ORG_ID, DEMO_USER_ID);
    expect(await store.resolveMcpApiKey(key)).toBeNull();
  });

  it("deduplicates webhook events and gates publishing on build verification", async () => {
    const first = await store.recordWebhookEvent("evt_test_1", "razorpay", "payment.captured");
    const second = await store.recordWebhookEvent("evt_test_1", "razorpay", "payment.captured");
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);

    const created = await store.createTemplate(
      {
        title: "Unverified Template",
        description: "This template has not been verified yet.",
        category: "Portfolio",
        framework: "HTML + Next.js",
        tier: "free",
        prompt_text: "prompt",
        tags: [],
        source_html: "<!doctype html><html><body><h1>hi</h1></body></html>",
        build_status: "pending",
      },
      DEMO_USER_ID,
    );
    await expect(store.publishTemplate(created.template.id, true, DEMO_USER_ID)).rejects.toMatchObject({ code: "BUILD_FAILED" });
    const verified: TemplateRow = await store.updateTemplate(created.template.id, { build_status: "passed", build_log: "ok" });
    const published = await store.publishTemplate(verified.id, true, DEMO_USER_ID);
    expect(published.is_published).toBe(true);
    await expect(
      store.createTemplate(
        {
          title: "Duplicate Slug",
          slug: created.template.slug,
          description: "This should not be allowed to reuse the same slug.",
          category: "Portfolio",
          framework: "HTML + Next.js",
          tier: "free",
          prompt_text: "prompt",
          tags: [],
          source_html: "<!doctype html><html><head><title>Dup</title></head><body><h1>dup</h1></body></html>",
        },
        DEMO_USER_ID,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("prevents deleting templates that projects depend on", async () => {
    const used = (await store.listTemplates()).find((t) => t.slug === "kova")!;
    await expect(store.deleteTemplate(used.id, DEMO_USER_ID)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
