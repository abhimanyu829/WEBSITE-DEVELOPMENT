import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { notFound } from "next/navigation";
import { getAuthContext, requirePlatformAdmin, requirePlatformAdminPage } from "@/lib/auth";
import { hasSecurityPermission, type SecurityPermission } from "@/lib/security-permissions";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export type GlobalControlKey = "agent_execution" | "terminal" | "model_provider" | "connector" | "mcp" | "egress" | "new_editor_sessions" | "project_suspension";

export const DEFAULT_GLOBAL_CONTROLS: Record<GlobalControlKey, boolean> = {
  agent_execution: false,
  terminal: false,
  model_provider: false,
  connector: false,
  mcp: false,
  egress: false,
  new_editor_sessions: false,
  project_suspension: false,
};

export function requireReason(value: unknown, action: string, minLength = 4): string {
  const reason = String(value ?? "").trim();
  if (reason.length < minLength) throw new AppError("VALIDATION_ERROR", `A reason of at least ${minLength} characters is required to ${action}.`, 400);
  return reason;
}

export async function requireSecurityPermission(permission: SecurityPermission): Promise<AuthContext> {
  // Admin API handlers call requirePlatformAdmin() first (Secret Admin gate).
  // Resolve the context here and re-check platform-admin status defensively
  // without emitting duplicate access-attempt audit rows.
  const auth = await getAuthContext();
  if (!auth.isPlatformAdmin) {
    throw new AppError("NOT_FOUND", "Not found.", 404);
  }
  if (!hasSecurityPermission(auth, permission)) {
    throw new AppError("FORBIDDEN", `Security permission "${permission}" is required for this action.`, 403, { code: "SECURITY_PERMISSION_REQUIRED", permission });
  }
  return auth;
}

/**
 * Server-page guard for Security Operations Centre routes. Denied or
 * unauthenticated access renders the standard 404 page (Secret Admin Access).
 */
export async function requireSecurityPagePermission(permission: SecurityPermission): Promise<AuthContext> {
  const auth = await requirePlatformAdminPage();
  if (!hasSecurityPermission(auth, permission)) notFound();
  return auth;
}

export async function auditSecurity(input: { actorUserId: string | null; orgId?: string | null; action: string; targetType: string; targetId: string | null; reason?: string | null; metadata?: Record<string, unknown> }): Promise<void> {
  const store = getStore();
  await store.writeAudit({
    org_id: input.orgId ?? null,
    actor_user_id: input.actorUserId,
    action: input.action,
    resource_type: input.targetType,
    resource_id: input.targetId,
    ...(input.metadata ? { metadata: input.metadata as never } : {}),
  });
  if (input.actorUserId) {
    await store.insertRow("admin_security_interventions", {
      admin_user_id: input.actorUserId,
      action: input.action,
      target_type: input.targetType,
      target_id: input.targetId ?? "-",
      reason: input.reason ?? "security operation",
      outcome: "completed",
      detail: input.metadata ?? {},
    });
  }
}

export async function getGlobalControls(): Promise<Record<GlobalControlKey, boolean>> {
  await ensureAgentSeed();
  const row = await getStore().getOne<Record<string, unknown>>("security_policy_settings", { key: "security.global_controls" });
  const value = (row?.value ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.keys(DEFAULT_GLOBAL_CONTROLS).map((key) => [key, value[key] === true])) as Record<GlobalControlKey, boolean>;
}

export async function setGlobalControl(input: { actorUserId: string | null; key: GlobalControlKey; disabled: boolean; reason: string }): Promise<Record<GlobalControlKey, boolean>> {
  await ensureAgentSeed();
  const reason = requireReason(input.reason, "change a global emergency control");
  const store = getStore();
  const current = await getGlobalControls();
  const next = { ...current, [input.key]: input.disabled };
  const existing = await store.getOne<Record<string, unknown>>("security_policy_settings", { key: "security.global_controls" });
  if (existing) {
    await store.updateRows("security_policy_settings", { id: existing.id }, { value: next, updated_by: input.actorUserId, updated_at: new Date().toISOString() });
  } else {
    await store.insertRow("security_policy_settings", { key: "security.global_controls", value: next, description: "Global emergency controls", updated_by: input.actorUserId });
  }
  await store.insertRow("configuration_change_events", { key: `security.global_controls:${input.key}`, before: current, after: next, actor_user_id: input.actorUserId });
  await auditSecurity({ actorUserId: input.actorUserId, action: "admin.security.global_control_changed", targetType: "security_global_control", targetId: input.key, reason, metadata: { key: input.key, disabled: input.disabled } });
  return next;
}

export async function isGlobalControlDisabled(key: GlobalControlKey): Promise<boolean> {
  const controls = await getGlobalControls();
  return controls[key] === true;
}

export async function assertGlobalControlEnabled(key: GlobalControlKey, message: string): Promise<void> {
  if (await isGlobalControlDisabled(key)) {
    throw new AppError("FORBIDDEN", message, 503, { code: "GLOBAL_CONTROL_DISABLED", control: key });
  }
}

/**
 * Account/workspace restrictions: suspended account and quarantined workspace fail closed for
 * all AI development runtime operations without deleting any project assets or financial records.
 */
export async function assertRuntimeAccessAllowed(orgId: string, userId?: string | null): Promise<void> {
  const store = getStore();
  await assertGlobalControlEnabled("project_suspension", "Project operations are temporarily suspended by a platform admin.");
  const org = await store.requireOrg(orgId);
  if (org.suspended_at) throw new AppError("WORKSPACE_QUARANTINED", "This workspace is suspended by a platform administrator.", 403);
  if (userId) {
    const account = await store.getOne<Record<string, unknown>>("account_security_states", { org_id: orgId, user_id: userId });
    if (account && account.status === "suspended") throw new AppError("ACCOUNT_SUSPENDED", "This account is suspended pending administrator review.", 403);
  }
  const workspace = await store.getOne<Record<string, unknown>>("workspace_security_states", { org_id: orgId });
  if (workspace && workspace.status === "quarantined") throw new AppError("WORKSPACE_QUARANTINED", "This workspace is quarantined by a platform administrator.", 403);
}

export interface RuntimeUsageLimits {
  maxActiveSessionsPerUser: number;
  maxConcurrentAgentsPerOrg: number;
  maxPreviewSessionsPerOrg: number;
  maxTerminalExecutionsPerDay: number;
  maxConnectorExecutionsPerDay: number;
  maxMcpOperationsPerDay: number;
  maxAgentExecutionMs: number;
  maxTerminalDurationMs: number;
  maxTokensPerTask: number;
}

export const DEFAULT_RUNTIME_USAGE_LIMITS: RuntimeUsageLimits = {
  maxActiveSessionsPerUser: 5,
  maxConcurrentAgentsPerOrg: 10,
  maxPreviewSessionsPerOrg: 5,
  maxTerminalExecutionsPerDay: 500,
  maxConnectorExecutionsPerDay: 1000,
  maxMcpOperationsPerDay: 500,
  maxAgentExecutionMs: 100_000,
  maxTerminalDurationMs: 300_000,
  maxTokensPerTask: 32_000,
};

export async function getRuntimeUsageLimits(): Promise<RuntimeUsageLimits> {
  const configured = await getSecuritySetting<Partial<RuntimeUsageLimits>>("security.usage_limits", {});
  const merged = { ...DEFAULT_RUNTIME_USAGE_LIMITS };
  for (const key of Object.keys(merged) as Array<keyof RuntimeUsageLimits>) {
    const value = Number(configured?.[key]);
    if (Number.isFinite(value) && value >= 1) merged[key] = Math.trunc(value);
  }
  return merged;
}

export type UsageLimitResource = "active_sessions_per_user" | "concurrent_agents_per_org" | "preview_sessions_per_org" | "terminal_executions_per_day" | "connector_executions_per_day" | "mcp_operations_per_day";

const USAGE_LIMIT_KEY: Record<UsageLimitResource, keyof RuntimeUsageLimits> = {
  active_sessions_per_user: "maxActiveSessionsPerUser",
  concurrent_agents_per_org: "maxConcurrentAgentsPerOrg",
  preview_sessions_per_org: "maxPreviewSessionsPerOrg",
  terminal_executions_per_day: "maxTerminalExecutionsPerDay",
  connector_executions_per_day: "maxConnectorExecutionsPerDay",
  mcp_operations_per_day: "maxMcpOperationsPerDay",
};

/** Enforces admin-configurable usage budgets (D.8/D.11) before starting new runtime workloads. */
export async function assertUsageLimit(input: { resource: UsageLimitResource; current: number; orgId: string }): Promise<void> {
  const limits = await getRuntimeUsageLimits();
  const limit = limits[USAGE_LIMIT_KEY[input.resource]];
  if (input.current >= limit) {
    throw new AppError("RATE_LIMITED", `Runtime usage limit reached for ${input.resource.replace(/_/g, " ")} (${limit}). Wait for an active workload to finish or ask an administrator to raise the limit.`, 429, { code: "USAGE_LIMIT_REACHED", resource: input.resource, limit, orgId: input.orgId });
  }
}

export async function getSecuritySetting<T>(key: string, fallback: T): Promise<T> {
  await ensureAgentSeed();
  const row = await getStore().getOne<Record<string, unknown>>("security_policy_settings", { key });
  if (!row || row.value === null || row.value === undefined) return fallback;
  return row.value as T;
}

export async function setSecuritySetting(input: { actorUserId: string | null; key: string; value: Record<string, unknown>; description?: string | null; reason: string }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const reason = requireReason(input.reason, "change a security policy setting");
  if (!input.key.startsWith("security.")) throw new AppError("VALIDATION_ERROR", "Only security.* settings may be changed through the security policy endpoint.", 400);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("security_policy_settings", { key: input.key });
  const row = existing
    ? (await store.updateRows("security_policy_settings", { id: existing.id }, { value: input.value, updated_by: input.actorUserId, updated_at: new Date().toISOString() }))[0] ?? existing
    : await store.insertRow("security_policy_settings", { key: input.key, value: input.value, description: input.description ?? null, updated_by: input.actorUserId });
  await store.insertRow("configuration_change_events", { key: `security_setting:${input.key}`, before: existing ?? null, after: row, actor_user_id: input.actorUserId });
  await auditSecurity({ actorUserId: input.actorUserId, action: "admin.security.setting_changed", targetType: "security_policy_setting", targetId: input.key, reason, metadata: { key: input.key } });
  return row;
}

export async function emitRuntimeEvent(input: { orgId: string; eventType: string; aggregateType?: string; aggregateId?: string; payload?: Record<string, unknown>; idempotencyKey?: string }): Promise<void> {
  const store = getStore();
  const eventId = `evt_${crypto.randomUUID()}`;
  if (input.idempotencyKey) {
    const existing = await store.getOne<Record<string, unknown>>("runtime_events", { org_id: input.orgId, idempotency_key: input.idempotencyKey });
    if (existing) return;
  }
  try {
    await store.insertRow("runtime_events", {
      org_id: input.orgId,
      event_id: eventId,
      event_type: input.eventType,
      aggregate_type: input.aggregateType ?? null,
      aggregate_id: input.aggregateId ?? null,
      payload: input.payload ?? {},
      idempotency_key: input.idempotencyKey ?? null,
      status: "delivered",
      delivered_at: new Date().toISOString(),
      metadata: {},
    });
  } catch {
    // The event bus must never break the caller's primary audited transaction; runtime_events is retried by workers.
  }
}
