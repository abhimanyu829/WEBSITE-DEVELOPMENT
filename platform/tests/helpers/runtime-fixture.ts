import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getStore } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { ensurePhase36Seeds } from "@/features/phase36/bootstrap";

export interface RuntimeFixture {
  cleanup: () => void;
  suffix: () => string;
  createOrg: (plan?: "free" | "pro" | "enterprise") => Promise<string>;
  authFor: (orgId: string, overrides?: Partial<AuthContext>) => AuthContext;
  createProject: (orgId: string, userId: string) => Promise<string>;
}

/** Shared local-store fixture for executable Phase 34/35 security and workflow specs. */
export async function initRuntimeFixture(prefix = "getlayers-spec-"): Promise<RuntimeFixture> {
  const tempDir = mkdtempSync(join(tmpdir(), prefix));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.CONNECTOR_VAULT_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.AGENT_TASK_TOKEN_SECRET = "getlayers-spec-task-token-signing-secret";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.AGENT_TERMINAL_RUNNER_URL;
  delete process.env.AGENT_TERMINAL_RUNNER_TOKEN;
  delete process.env.PREVIEW_STREAM_PROVIDER_URL;
  delete process.env.PREVIEW_STREAM_PROVIDER_TOKEN;
  delete process.env.SECURITY_ALERT_WEBHOOK_URL;
  delete process.env.SECURITY_ALERT_WEBHOOK_TOKEN;
  delete process.env.AGENT_MODEL_PROVIDER_URL;
  delete process.env.AGENT_MODEL_PROVIDER_TOKEN;
  await ensureExtensionSeed();
  await ensureAgentSeed();
  await ensurePhase36Seeds();
  const suffix = () => randomUUID().slice(0, 8);
  const createOrg = async (plan: "free" | "pro" | "enterprise" = "enterprise") => {
    const store = getStore();
    const id = `org-${suffix()}`;
    const now = new Date().toISOString();
    await store.insertRow("organizations", { id, clerk_org_id: null, name: `Spec ${id.slice(-4)}`, slug: `spec-${id.slice(-8)}`, plan, plan_status: "active", plan_source: "test", plan_current_period_end: null, suspended_at: null, created_at: now, updated_at: now });
    await store.materializeEntitlements(id, plan);
    return id;
  };
  const authFor = (orgId: string, overrides: Partial<AuthContext> = {}): AuthContext => {
    const userId = overrides.userId ?? `user-${suffix()}`;
    return { userId, orgId, role: "owner", plan: "enterprise", email: `${userId}@example.test`, displayName: "Spec Tester", isPlatformAdmin: false, isElevatedAdmin: false, securityPermissions: [], isDemo: false, ...overrides };
  };
  const createProject = async (orgId: string, userId: string) => {
    const store = getStore();
    const templates = await store.listTemplates({ publishedOnly: true });
    const template = templates.find((tpl) => tpl.slug === "kova") ?? templates.find((tpl) => tpl.tier === "free") ?? templates[0];
    if (!template) throw new Error("No template available");
    return (await store.createProjectFromTemplate({ orgId, userId, templateId: template.id, name: `Spec project ${suffix()}` })).id;
  };
  return {
    cleanup: () => rmSync(tempDir, { recursive: true, force: true }),
    suffix,
    createOrg,
    authFor,
    createProject,
  };
}
