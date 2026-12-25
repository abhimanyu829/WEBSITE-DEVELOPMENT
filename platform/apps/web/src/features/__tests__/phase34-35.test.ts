import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { isAllowedPreviewStreamContentType } from "@getlayers/preview-stream";
import { getBuiltInSkill } from "@getlayers/skills";

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });

import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { createEditorSession } from "@/features/agent/sessions";
import { createAgentTask, getAgentTask, retryAgentTask } from "@/features/agent/tasks";
import { listProjectChangesets } from "@/features/agent/changesets";
import { requestTerminalExecution } from "@/features/terminal/terminal";
import { createMcpGrant } from "@/features/skills/grants";
import { encryptMcpCredential, callMcpTool } from "@/features/mcp-gateway/client";
import { setGlobalControl, setSecuritySetting, getRuntimeUsageLimits } from "@/features/security/guard";
import { escalateUnacknowledgedIncidents, buildRedAlertBody, RED_ALERT_SUBJECT } from "@/features/security/alerts";
import { hasSecurityPermission } from "@/lib/security-permissions";

let tempDir = "";

function suffix(): string { return randomUUID().slice(0, 8); }

async function expectAppError(promise: Promise<unknown>): Promise<AppError> {
  try { await promise; } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("Expected AppError");
}

async function createOrg(plan: "enterprise" = "enterprise"): Promise<string> {
  const store = getStore();
  const id = `org-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", { id, clerk_org_id: null, name: `Org ${id.slice(-4)}`, slug: `o-${id.slice(-8)}`, plan, plan_status: "active", plan_source: "test", plan_current_period_end: null, suspended_at: null, created_at: now, updated_at: now });
  await store.materializeEntitlements(id, plan);
  return id;
}

function authFor(orgId: string, overrides: Partial<AuthContext> = {}): AuthContext {
  const userId = overrides.userId ?? `user-${suffix()}`;
  return { userId, orgId, role: "owner", plan: "enterprise", email: `${userId}@example.test`, displayName: "Tester", isPlatformAdmin: false, isElevatedAdmin: false, securityPermissions: [], isDemo: false, ...overrides };
}

async function createProject(orgId: string, userId: string): Promise<string> {
  const store = getStore();
  const templates = await store.listTemplates({ publishedOnly: true });
  const template = templates.find((tpl) => tpl.slug === "kova") ?? templates.find((tpl) => tpl.tier === "free") ?? templates[0];
  if (!template) throw new Error("no template");
  return (await store.createProjectFromTemplate({ orgId, userId, templateId: template.id, name: `P ${suffix()}` })).id;
}

async function withUsageLimits(patch: Record<string, unknown>, fn: () => Promise<void>): Promise<void> {
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("security_policy_settings", { key: "security.usage_limits" });
  const previous = { ...((existing?.value as Record<string, unknown> | undefined) ?? {}) };
  await setSecuritySetting({ actorUserId: null, key: "security.usage_limits", value: { ...previous, ...patch }, reason: "test usage limit" });
  try { await fn(); } finally {
    await setSecuritySetting({ actorUserId: null, key: "security.usage_limits", value: previous, reason: "restore test usage limit" });
  }
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-p34-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.CONNECTOR_VAULT_KEY = Buffer.alloc(32, 7).toString("base64");
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.AGENT_TERMINAL_RUNNER_URL;
  delete process.env.AGENT_TERMINAL_RUNNER_TOKEN;
  delete process.env.PREVIEW_STREAM_PROVIDER_URL;
  delete process.env.PREVIEW_STREAM_PROVIDER_TOKEN;
  delete process.env.SECURITY_ALERT_WEBHOOK_URL;
  delete process.env.SECURITY_ALERT_WEBHOOK_TOKEN;
  await ensureExtensionSeed();
  await ensureAgentSeed();
});

afterAll(() => { if (tempDir) rmSync(tempDir, { recursive: true, force: true }); });

describe("Phase 28/33 global emergency controls enforcement", () => {
  it("enforces connector, mcp, egress and project_suspension global controls", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const session = await createEditorSession({ auth, projectId });

    // project_suspension blocks new runtime sessions and tasks.
    await setGlobalControl({ actorUserId: auth.userId, key: "project_suspension", disabled: true, reason: "test suspension control" });
    try {
      const blocked = await expectAppError(createEditorSession({ auth, projectId }));
      expect(blocked.code).toBe("FORBIDDEN");
      expect(JSON.stringify(blocked.details)).toContain("GLOBAL_CONTROL_DISABLED");
    } finally {
      await setGlobalControl({ actorUserId: auth.userId, key: "project_suspension", disabled: false, reason: "restore test suspension control" });
    }

    // connector control blocks connector grants and looks up connections only after the control check.
    await setGlobalControl({ actorUserId: auth.userId, key: "connector", disabled: true, reason: "test connector control" });
    try {
      const blocked = await expectAppError((await import("@/features/skills/grants")).createConnectorGrant({ auth, sessionId: session.id, providerKey: "stripe", capabilities: ["*"] }));
      expect(blocked.code).toBe("FORBIDDEN");
      expect(JSON.stringify(blocked.details)).toContain("GLOBAL_CONTROL_DISABLED");
    } finally {
      await setGlobalControl({ actorUserId: auth.userId, key: "connector", disabled: false, reason: "restore test connector control" });
    }

    // mcp control blocks MCP grants.
    await setGlobalControl({ actorUserId: auth.userId, key: "mcp", disabled: true, reason: "test mcp control" });
    try {
      const blocked = await expectAppError(createMcpGrant({ auth, sessionId: session.id, mcpConnectionId: "missing" }));
      expect(blocked.code).toBe("FORBIDDEN");
      expect(JSON.stringify(blocked.details)).toContain("GLOBAL_CONTROL_DISABLED");
    } finally {
      await setGlobalControl({ actorUserId: auth.userId, key: "mcp", disabled: false, reason: "restore test mcp control" });
    }

    // egress emergency control denies otherwise allowlisted package registry access at the policy engine.
    await setGlobalControl({ actorUserId: auth.userId, key: "egress", disabled: true, reason: "test egress control" });
    try {
      const denied = await requestTerminalExecution({
        auth,
        rawRequest: {
          editorSessionId: session.id, workspaceId: session.workspaceId, projectId,
          operationCategory: "install", executable: "npm", args: ["install", "https://registry.npmjs.org/pkg"],
          cwd: "/workspace", envProfile: "sandbox", policyProfile: "frontend_development",
        },
      });
      expect(denied.status).toBe("denied");
      expect(String(denied.errorCode)).toBe("EGRESS_DENIED");
    } finally {
      await setGlobalControl({ actorUserId: auth.userId, key: "egress", disabled: false, reason: "restore test egress control" });
    }
  });
});

describe("Phase 25/35 usage budgets, timeout, cancel and retry", () => {
  it("enforces admin-configured usage limits for sessions and previews", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    await withUsageLimits({ maxActiveSessionsPerUser: 1 }, async () => {
      const first = await createEditorSession({ auth, projectId });
      expect(first.status).toBe("ACTIVE");
      const limited = await expectAppError(createEditorSession({ auth, projectId }));
      expect(limited.code).toBe("RATE_LIMITED");
      expect(JSON.stringify(limited.details)).toContain("USAGE_LIMIT_REACHED");
      expect((await getRuntimeUsageLimits()).maxActiveSessionsPerUser).toBe(1);
    });
  });

  it("times out a slow task into FAILED without committing, then retries cleanly from a clean state", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const session = await createEditorSession({ auth, projectId });
    const beforeFiles = await getStore().getProjectFiles(projectId);
    let failedTaskId = "";
    await withUsageLimits({ maxAgentExecutionMs: 1 }, async () => {
      const task = await createAgentTask({ auth, sessionId: session.id, prompt: "Add a contact form to the home page" });
      expect(task.state).toBe("FAILED");
      failedTaskId = String(task.id);
      expect(String(task.summary)).toContain("previous verified revision remains intact");
      const cs = await listProjectChangesets(orgId, projectId);
      expect(cs.every((changeset) => !changeset.committed)).toBe(true);
      expect(await getStore().getProjectFiles(projectId)).toEqual(beforeFiles);
    });
    const retried = await retryAgentTask(auth, failedTaskId);
    expect(retried.state).toBe("COMPLETED");
    expect(String(retried.id)).not.toBe(failedTaskId);
    const after = await getStore().getProjectFiles(projectId);
    expect(after.some((file) => file.path === "components/ContactForm.tsx")).toBe(true);
    expect((await getAgentTask(auth, failedTaskId)).state).toBe("FAILED");
  });

  it("retries a failed task from a clean state after restoring the budget", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const session = await createEditorSession({ auth, projectId });
    let failedId = "";
    await withUsageLimits({ maxAgentExecutionMs: 1 }, async () => {
      const task = await createAgentTask({ auth, sessionId: session.id, prompt: "Add a contact form to the home page" });
      expect(["FAILED", "CANCELLED"]).toContain(task.state);
      failedId = String(task.id);
    });
    const retried = await retryAgentTask(auth, failedId);
    expect(retried.state).toBe("COMPLETED");
  });
});

describe("Phase 30 MCP gateway real client + tool gateway integration", () => {
  it("calls an authorized Streamable-HTTP MCP server through the agent tool gateway and audits it", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId);
    const session = await createEditorSession({ auth, projectId });
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        const rpc = JSON.parse(body) as { id: string; method: string; params: { name: string; arguments: Record<string, unknown> } };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: `echo:${rpc.params.name}` }] } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const connection = await getStore().insertRow("mcp_connections", {
        org_id: orgId,
        user_id: auth.userId,
        server_url: `http://127.0.0.1:${port}/mcp`,
        server_label: "Local echo MCP",
        auth_type: "oauth",
        credential_ref: encryptMcpCredential("test-mcp-access-token-123"),
        is_active: true,
      });
      await createMcpGrant({ auth, sessionId: session.id, mcpConnectionId: String(connection.id), approvedScopes: ["tools:call"] });
      const task = await createAgentTask({ auth, sessionId: session.id, prompt: `Use MCP connection ${String(connection.id)} tool echo` });
      expect(task.approvalLevel).toBe(3);
      expect(task.state).toBe("AWAITING_APPROVAL");
      const { approveAgentTask } = await import("@/features/agent/tasks");
      const approved = await approveAgentTask(auth, String(task.id), "Approved MCP call for test");
      expect(approved.state).toBe("COMPLETED");
      expect(JSON.stringify(approved)).not.toContain("echo:");
      const audits = await getStore().list<Record<string, unknown>>("mcp_tool_audit", { org_id: orgId }, { limit: 20 });
      expect(audits.some((row) => row.tool_name === "mcp:echo" && row.status === "ok")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("fails closed for unauthorized MCP connections and rejects non-JSON responses", async () => {
    const connection = { server_url: "https://mcp.example.test/mcp", is_active: true, credential_ref: null };
    const err = await expectAppError(callMcpTool({ connection, toolName: "echo", args: {}, fetchImpl: (async () => new Response("{}")) as unknown as typeof fetch }));
    expect(err.code).toBe("PROVIDER_NOT_CONFIGURED");
    const encrypted = encryptMcpCredential("test-mcp-access-token-123");
    const bad = await expectAppError(callMcpTool({ connection: { ...connection, credential_ref: encrypted }, toolName: "echo", args: {}, fetchImpl: (async () => new Response("<html>nope</html>", { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch }));
    expect(bad.code).toBe("PROVIDER_ERROR");
  });
});

describe("Phase 29/32/34 preview stream hardening, alerts escalation and adversarial output", () => {
  it("allows only opaque media stream content types for preview proxying", () => {
    expect(isAllowedPreviewStreamContentType("multipart/x-mixed-replace; boundary=frame")).toBe(true);
    expect(isAllowedPreviewStreamContentType("video/webm")).toBe(true);
    expect(isAllowedPreviewStreamContentType("image/jpeg")).toBe(true);
    expect(isAllowedPreviewStreamContentType("application/octet-stream")).toBe(true);
    expect(isAllowedPreviewStreamContentType("text/html")).toBe(false);
    expect(isAllowedPreviewStreamContentType("application/javascript")).toBe(false);
  });

  it("escalates unacknowledged high/critical incidents with notification and deduped escalation delivery", async () => {
    const orgId = await createOrg();
    const old = new Date(Date.now() - 30 * 60_000).toISOString();
    const incident = await getStore().insertRow("security_incidents", {
      org_id: orgId, incident_number: `SEC-ESC-${suffix()}`, severity: "critical", status: "open", title: "Unacknowledged critical test incident",
      primary_event_id: null, assigned_admin_id: null, containment_status: "none", resolution_summary: null, detection_reason: "controlled test escalation", recommended_action: "Acknowledge",
      created_by: null, metadata: {}, created_at: old,
    });
    const first = await escalateUnacknowledgedIncidents({ now: Date.now(), thresholdMs: 5 * 60_000 });
    expect(first.escalated).toBeGreaterThanOrEqual(1);
    expect(first.queued).toBeGreaterThanOrEqual(1);
    const deliveries = await getStore().list<Record<string, unknown>>("security_alert_deliveries", { incident_id: incident.id }, { limit: 50 });
    expect(deliveries.some((row) => String(row.subject).includes("ESCALATION 1"))).toBe(true);
    const notifications = await getStore().list<Record<string, unknown>>("notifications", { org_id: orgId, type: "critical_security_escalation" }, { limit: 20 });
    expect(notifications.length).toBeGreaterThanOrEqual(1);
    const second = await escalateUnacknowledgedIncidents({ now: Date.now(), thresholdMs: 5 * 60_000 });
    const deliveriesAfter = await getStore().list<Record<string, unknown>>("security_alert_deliveries", { incident_id: incident.id }, { limit: 50 });
    expect(deliveriesAfter.length).toBe(deliveries.length);
    expect(second.queued).toBe(0);
    expect(buildRedAlertBody({ orgId, incidentId: String(incident.id), incidentNumber: "SEC-1", severity: "critical", detectionTimestamp: old, userId: null, sessionId: null, projectId: null, agentId: null, eventCategory: "test", detectionExplanation: "token=supersecretvalue123", containmentStatus: "none", requiredAdministrativeAction: "Review" })).not.toContain("supersecretvalue123");
    expect(RED_ALERT_SUBJECT).toBe("CRITICAL SECURITY ALERT — AI DEVELOPMENT RUNTIME");
  });

  it("enforces least-privilege security permission evaluation and skill integrity on read events", async () => {
    expect(hasSecurityPermission({ isPlatformAdmin: false, securityPermissions: ["security.session.inspect"] }, "security.session.inspect")).toBe(false);
    expect(hasSecurityPermission({ isPlatformAdmin: true, securityPermissions: ["security.session.inspect"] }, "security.session.inspect")).toBe(true);
    expect(hasSecurityPermission({ isPlatformAdmin: true, securityPermissions: ["security.session.inspect"] }, "security.session.terminate")).toBe(false);
    expect(hasSecurityPermission({ isPlatformAdmin: true, isElevatedAdmin: true }, "security.account.suspend")).toBe(true);
    const skill = getBuiltInSkill("nextjs-development")!;
    expect(skill.integrityHash.length).toBe(64);
  });
});
