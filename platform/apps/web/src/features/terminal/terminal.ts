import { randomUUID } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import {
  TerminalExecutionBroker,
  RemoteTerminalRuntime,
  TERMINAL_PROFILES,
  detectDangerousOperation,
  evaluateCommandPolicy,
  extractRequestedDestinations,
  validateTerminalRequest,
  type PolicyLayer,
  type TerminalProfile,
  type TerminalRequestInput,
  type TerminalRuntime,
} from "@getlayers/agent-terminal";
import { env } from "@/lib/env";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { assertSessionUsable, getEditorSessionForOrg } from "@/features/agent/sessions";
import { assertGlobalControlEnabled, assertRuntimeAccessAllowed, assertUsageLimit, auditSecurity, emitRuntimeEvent, getRuntimeUsageLimits, isGlobalControlDisabled } from "@/features/security/guard";
import { ingestSecurityEvent } from "@/features/security/security";
import { checkFeature } from "@/features/entitlements/engine";
import { resolveServingSandboxAdapter } from "@/features/production-upgrade/sandbox-adapters";
import type { SandboxAdapter } from "@getlayers/sandbox-adapters";

function runtimeConfigured(): boolean {
  return Boolean(env.agentTerminalRunnerUrl && env.agentTerminalRunnerToken);
}

function getRuntime(): TerminalRuntime {
  if (!runtimeConfigured()) {
    throw new AppError("TERMINAL_NOT_CONFIGURED", "The isolated agent terminal runtime is not configured. Add AGENT_TERMINAL_RUNNER_URL and AGENT_TERMINAL_RUNNER_TOKEN.", 503);
  }
  return new RemoteTerminalRuntime(env.agentTerminalRunnerUrl!, env.agentTerminalRunnerToken!);
}

/** Wraps an enabled+healthy Phase 43 sandbox adapter as a Phase 28 terminal runtime. */
function runtimeFromSandboxAdapter(adapter: SandboxAdapter): TerminalRuntime {
  return {
    name: `sandbox-adapter:${adapter.key}`,
    async execute(input) {
      const result = await adapter.runCommand(input.workspaceId, {
        executable: input.executable,
        args: input.args,
        cwd: input.cwd,
        timeoutMs: input.timeoutMs,
      });
      const max = input.maxOutputBytes ?? 200_000;
      return {
        exitCode: result.exitCode,
        stdout: result.stdout.slice(0, max),
        stderr: result.stderr.slice(0, max),
        durationMs: result.durationMs,
        timedOut: false,
      };
    },
    async cancel() {
      // Sandbox adapters kill command processes with the sandbox TTL; no separate cancel endpoint.
      return;
    },
    async health() {
      const health = await adapter.healthCheck();
      return { ok: health.ok, detail: health.ok ? `${adapter.key} healthy (${health.latencyMs}ms)` : health.error ?? `${adapter.key} unhealthy` };
    },
  };
}

/**
 * Phase 28 terminal runtime resolution:
 * 1. use the Phase 43 sandbox adapter registry when an enabled+healthy adapter exists;
 * 2. otherwise fall back to Phase 7/28 direct runner configuration (AGENT_TERMINAL_RUNNER_*).
 */
async function resolveTerminalRuntime(): Promise<TerminalRuntime | null> {
  try {
    const { adapter } = await resolveServingSandboxAdapter();
    return runtimeFromSandboxAdapter(adapter);
  } catch (error) {
    if (error instanceof AppError && (error.code === "PROVIDER_NOT_CONFIGURED" || error.code === "PROVIDER_ERROR")) {
      return runtimeConfigured() ? getRuntime() : null;
    }
    throw error;
  }
}

async function loadProfiles(): Promise<Record<string, TerminalProfile>> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("terminal_execution_profiles", { active: true }, { orderBy: "priority", ascending: true, limit: 100 });
  const profiles: Record<string, TerminalProfile> = { ...TERMINAL_PROFILES };
  for (const row of rows) {
    const key = String(row.key);
    profiles[key] = {
      key,
      name: String(row.name ?? key),
      allowedExecutables: Array.isArray(row.allowed_executables) ? (row.allowed_executables as unknown[]).map(String) : [],
      allowedOperations: Array.isArray(row.allowed_operations) ? (row.allowed_operations as unknown[]).map(String) : [],
      cwdConstraint: String(row.cwd_constraint ?? "/workspace"),
      maxTimeoutMs: Number(row.max_timeout_ms ?? 300000),
      maxCpuMs: Number(row.max_cpu_ms ?? 120000),
      maxMemoryMb: Number(row.max_memory_mb ?? 2048),
      networkEgressAllowed: row.network_egress_allowed === true,
      approvalRequired: row.approval_required === true,
      priority: Number(row.priority ?? 100),
    };
  }
  return profiles;
}

async function policyLayersFor(orgId: string, sessionId: string, context?: { userId?: string | null; plan?: string | null; projectId?: string | null; policyProfile?: string | null }): Promise<PolicyLayer[]> {
  const store = getStore();
  const layers: PolicyLayer[] = [{ source: "platform", requireApproval: false, networkAllowed: true }];
  // Per-plan / per-user / per-project terminal profile assignments + exceptions + temporary block.
  if (context?.policyProfile) {
    const profileRow = await store.getOne<Record<string, unknown>>("terminal_execution_profiles", { key: context.policyProfile });
    const assignments = ((profileRow?.metadata as Record<string, unknown> | undefined)?.assignments ?? null) as { plans?: string[]; users?: string[]; projects?: string[]; exceptions?: string[]; block?: boolean } | null;
    if (assignments) {
      const exceptions = assignments.exceptions ?? [];
      const isException = Boolean((context.userId && exceptions.includes(context.userId)) || (context.projectId && exceptions.includes(context.projectId)) || (context.plan && exceptions.includes(context.plan)));
      if (assignments.block === true && !isException) layers.push({ source: "admin", profileKeys: [] });
      const allowed = new Set<string>();
      for (const plan of assignments.plans ?? []) allowed.add(`plan:${plan}`);
      for (const user of assignments.users ?? []) allowed.add(`user:${user}`);
      for (const project of assignments.projects ?? []) allowed.add(`project:${project}`);
      if (allowed.size > 0 && !isException) {
        const matched = (context.plan && allowed.has(`plan:${context.plan}`)) || (context.userId && allowed.has(`user:${context.userId}`)) || (context.projectId && allowed.has(`project:${context.projectId}`));
        if (!matched) layers.push({ source: "admin", profileKeys: [] });
      }
    }
  }
  // Admin-configurable default-deny network egress policy + global egress emergency control.
  const networkPolicies = await store.list<Record<string, unknown>>("network_egress_policies", { active: true }, { limit: 10 });
  const activePolicy = networkPolicies.find((row) => row.key === "default") ?? networkPolicies[0];
  const egressDisabled = await isGlobalControlDisabled("egress");
  const adminLayer: PolicyLayer = { source: "admin" };
  if (activePolicy) {
    adminLayer.allowedDomains = Array.isArray(activePolicy.allowed_domains) ? (activePolicy.allowed_domains as unknown[]).map(String) : [];
    if (String(activePolicy.default_action ?? "deny") === "deny" && adminLayer.allowedDomains.length === 0) adminLayer.networkAllowed = false;
  }
  if (egressDisabled) adminLayer.networkAllowed = false;
  layers.push(adminLayer);
  const session = await store.getOne<Record<string, unknown>>("editor_sessions", { id: sessionId, org_id: orgId });
  if (session && session.status !== "ACTIVE" && session.status !== "IDLE") {
    layers.push({ source: "workspace", disabled: true });
  }
  const workspace = await store.getOne<Record<string, unknown>>("workspace_security_states", { org_id: orgId });
  if (workspace && workspace.status === "quarantined") layers.push({ source: "workspace", disabled: true });
  return layers;
}

function userView(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    editorSessionId: String(row.editor_session_id),
    projectId: String(row.project_id),
    operationCategory: String(row.operation_category),
    executable: String(row.executable),
    args: row.args ?? [],
    cwd: String(row.cwd),
    policyProfile: String(row.policy_profile),
    status: String(row.status),
    exitCode: row.exit_code ?? null,
    durationMs: row.duration_ms ?? null,
    policyVersion: Number(row.policy_version ?? 1),
    outputClassification: row.output_classification ?? null,
    resultSummary: row.result_summary ?? null,
    errorCode: row.error_code ?? null,
    errorMessage: row.error_message ?? null,
    createdAt: row.created_at ?? null,
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
    metadata: { outputStoredInternallyOnly: true },
  };
}

async function persistBrokerResult(input: {
  auth: AuthContext;
  requestRow: Record<string, unknown>;
  request: TerminalRequestInput;
  result: Awaited<ReturnType<TerminalExecutionBroker["execute"]>>;
}): Promise<Record<string, unknown>> {
  const store = getStore();
  const { auth, requestRow, request, result } = input;
  const now = new Date().toISOString();
  const status = result.status === "require_approval" ? "awaiting_approval" : result.status;
  await store.updateRows("terminal_execution_requests", { id: requestRow.id }, {
    status,
    exit_code: result.exitCode,
    duration_ms: result.durationMs,
    output_classification: result.outputClassification,
    policy_version: request.policyVersion ?? 1,
    result_summary: result.summary,
    error_code: result.status === "denied" ? result.policy.code : result.status === "timeout" ? "TIMEOUT" : result.status === "failed" ? "EXECUTION_FAILED" : result.status === "require_approval" ? "APPROVAL_REQUIRED" : null,
    error_message: result.status === "denied" ? result.policy.reason : result.status === "failed" ? result.summary : null,
    started_at: result.status === "denied" || result.status === "require_approval" ? null : now,
    finished_at: result.status === "denied" || result.status === "require_approval" ? null : now,
  });
  await store.insertRow("terminal_policy_decisions", {
    org_id: auth.orgId,
    terminal_request_id: requestRow.id,
    request_id: requestRow.request_id,
    request_payload: { executable: request.executable, args: request.args, cwd: request.cwd, operationCategory: request.operationCategory, policyProfile: request.policyProfile },
    decision: result.policy.decision,
    code: result.policy.code,
    reason: result.policy.reason,
    profile_key: result.policy.profileKey,
    matched_rule: result.policy.matchedRule,
    policy_version: request.policyVersion ?? 1,
    actor_user_id: auth.userId,
    metadata: { destinations: result.destinations },
  });
  for (const audit of result.audit) {
    await store.insertRow("terminal_execution_events", {
      org_id: auth.orgId,
      request_id: requestRow.id,
      terminal_request_id: requestRow.id,
      event_type: audit.eventType.replace(/^terminal\./, ""),
      stream: null,
      redacted_output: null,
      detail: audit.detail,
      occurred_at: now,
    });
  }
  if (result.redactedOutput) {
    await store.insertRow("terminal_execution_events", {
      org_id: auth.orgId,
      request_id: requestRow.id,
      terminal_request_id: requestRow.id,
      event_type: "output_captured",
      stream: "combined",
      redacted_output: result.redactedOutput,
      detail: { classification: result.outputClassification, redactions: "applied" },
      occurred_at: now,
    });
  }
  await emitRuntimeEvent({ orgId: auth.orgId, eventType: "terminal.requested", aggregateType: "terminal_request", aggregateId: String(requestRow.id), payload: { executable: request.executable, operationCategory: request.operationCategory, policyDecision: result.policy.decision } });
  if (result.status === "denied") {
    await emitRuntimeEvent({ orgId: auth.orgId, eventType: "terminal.blocked", aggregateType: "terminal_request", aggregateId: String(requestRow.id), payload: { code: result.policy.code, reason: result.policy.reason } });
    await ingestSecurityEvent({
      orgId: auth.orgId,
      eventType: "terminal.blocked",
      category: "terminal_abuse",
      source: "terminal_broker",
      editorSessionId: request.editorSessionId,
      agentRunId: request.agentRunId ?? null,
      terminalRequestId: String(requestRow.id),
      projectId: request.projectId,
      toolName: request.executable,
      policyResult: "denied",
      actorUserId: auth.userId,
      detail: { code: result.policy.code, reason: result.policy.reason, executable: request.executable, operationCategory: request.operationCategory, matchedRule: result.policy.matchedRule },
    });
  } else {
    if (result.status === "require_approval") await emitRuntimeEvent({ orgId: auth.orgId, eventType: "terminal.approval_required", aggregateType: "terminal_request", aggregateId: String(requestRow.id), payload: { reason: result.policy.reason } });
    else await emitRuntimeEvent({ orgId: auth.orgId, eventType: "terminal.approved", aggregateType: "terminal_request", aggregateId: String(requestRow.id), payload: { status: result.status } });
    await emitRuntimeEvent({ orgId: auth.orgId, eventType: "terminal.completed", aggregateType: "terminal_request", aggregateId: String(requestRow.id), payload: { status: result.status, exitCode: result.exitCode, durationMs: result.durationMs } });
  }
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "terminal.request.executed", targetType: "terminal_execution_request", targetId: String(requestRow.id), metadata: { status: result.status, policyDecision: result.policy.decision, executable: request.executable, operationCategory: request.operationCategory } });
  const updated = await store.getOne<Record<string, unknown>>("terminal_execution_requests", { id: requestRow.id });
  return updated ? userView(updated) : userView({ ...requestRow, status });
}

/**
 * Phase 28 terminal entry point. Accepts only structured requests, applies the command policy engine,
 * dangerous-operation detection and egress policy, executes in an isolated runtime with no shell,
 * redacts output before storage/display, and emits security events for denials.
 */
export async function requestTerminalExecution(input: { auth: AuthContext; rawRequest: unknown }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const { auth } = input;
  await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
  await assertGlobalControlEnabled("terminal", "Terminal execution is temporarily disabled by a platform admin.");
  const request = validateTerminalRequest(input.rawRequest);
  const terminalLimits = await getRuntimeUsageLimits();
  if (request.timeoutMs !== undefined && request.timeoutMs > terminalLimits.maxTerminalDurationMs) {
    throw new AppError("RATE_LIMITED", `Terminal timeout exceeds the configured maximum of ${terminalLimits.maxTerminalDurationMs} ms.`, 429, { code: "USAGE_LIMIT_REACHED", limit: terminalLimits.maxTerminalDurationMs });
  }
  const session = await assertSessionUsable(auth.orgId, request.editorSessionId);
  if (String(session.user_id) !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "Terminal requests are limited to your own editor session.", 403);
  if (String(session.project_id) !== request.projectId) throw new AppError("FORBIDDEN", "Terminal request project does not match the editor session project.", 403);
  const workspace = await getStore().getOne<Record<string, unknown>>("agent_workspaces", { id: request.workspaceId, org_id: auth.orgId, session_id: request.editorSessionId });
  if (!workspace) throw new AppError("FORBIDDEN", "Terminal request workspace does not belong to this editor session.", 403);
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.terminal", userId: auth.userId, operation: `terminal:${request.operationCategory}` });
  const store = getStore();
  const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
  const todayRequests = await store.list<Record<string, unknown>>("terminal_execution_requests", { org_id: auth.orgId }, { limit: 1000 });
  const todayCount = todayRequests.filter((row) => Date.parse(String(row.created_at ?? 0)) >= dayStart.getTime()).length;
  await assertUsageLimit({ resource: "terminal_executions_per_day", current: todayCount, orgId: auth.orgId });
  if (request.idempotencyKey) {
    const existing = await store.getOne<Record<string, unknown>>("terminal_execution_requests", { org_id: auth.orgId, idempotency_key: request.idempotencyKey });
    if (existing) {
      if (String(existing.requested_by ?? "") !== auth.userId && auth.role === "member") {
        throw new AppError("CONFLICT", "Idempotency key belongs to another user.", 409);
      }
      return { ...userView(existing), idempotent: true };
    }
  }
  const profiles = await loadProfiles();
  const layers = await policyLayersFor(auth.orgId, request.editorSessionId, { userId: auth.userId, plan: auth.plan, projectId: request.projectId, policyProfile: request.policyProfile });
  const dangerous = detectDangerousOperation(request);
  const previewPolicy = evaluateCommandPolicy(request, layers, { profiles });
  const requestId = `tr_${randomUUID()}`;
  const row = await store.insertRow("terminal_execution_requests", {
    org_id: auth.orgId,
    request_id: requestId,
    editor_session_id: request.editorSessionId,
    workspace_id: request.workspaceId,
    project_id: request.projectId,
    agent_run_id: request.agentRunId ?? null,
    operation_category: request.operationCategory,
    executable: request.executable,
    args: request.args,
    cwd: request.cwd,
    env_profile: request.envProfile,
    policy_profile: request.policyProfile,
    resource_budget: request.resourceBudget ?? {},
    timeout_ms: request.timeoutMs ?? 120000,
    idempotency_key: request.idempotencyKey ?? null,
    status: "queued",
    policy_version: request.policyVersion ?? 1,
    requested_by: auth.userId,
    metadata: { destinations: extractRequestedDestinations(request) },
  });
  await store.insertRow("terminal_execution_events", { org_id: auth.orgId, request_id: row.id, terminal_request_id: row.id, event_type: "requested", detail: { executable: request.executable, operationCategory: request.operationCategory } });
  if (dangerous.prohibited || previewPolicy.decision !== "allow") {
    const lazyRuntime: TerminalRuntime = {
      name: "unused",
      execute: async () => { throw new AppError("TERMINAL_NOT_CONFIGURED", "Runtime must not execute denied commands.", 503); },
      cancel: async () => undefined,
      health: async () => ({ ok: false, detail: "unused" }),
    };
    const broker = new TerminalExecutionBroker(lazyRuntime, { profiles });
    const result = await broker.execute({ requestId, request, layers });
    return persistBrokerResult({ auth, requestRow: row, request, result });
  }
  const runtime = await resolveTerminalRuntime();
  if (!runtime) {
    const now = new Date().toISOString();
    await store.updateRows("terminal_execution_requests", { id: row.id }, { status: "failed", finished_at: now, error_code: "TERMINAL_NOT_CONFIGURED", error_message: "The isolated terminal runtime is not configured.", result_summary: "Terminal runtime is not configured. No command was executed." });
    await store.insertRow("terminal_policy_decisions", { org_id: auth.orgId, terminal_request_id: row.id, request_id: requestId, request_payload: { executable: request.executable, args: request.args, cwd: request.cwd, operationCategory: request.operationCategory }, decision: "allow", code: "OK", reason: "Policy allowed, but runtime is not configured.", profile_key: previewPolicy.profileKey, matched_rule: previewPolicy.matchedRule, policy_version: request.policyVersion ?? 1, actor_user_id: auth.userId, metadata: {} });
    await store.insertRow("terminal_execution_events", { org_id: auth.orgId, request_id: row.id, terminal_request_id: row.id, event_type: "failed", detail: { code: "TERMINAL_NOT_CONFIGURED" } });
    throw new AppError("TERMINAL_NOT_CONFIGURED", "The isolated agent terminal runtime is not configured. Add AGENT_TERMINAL_RUNNER_URL and AGENT_TERMINAL_RUNNER_TOKEN or enable a sandbox adapter.", 503);
  }
  const broker = new TerminalExecutionBroker(runtime, { profiles, maxOutputBytes: 200_000 });
  const result = await broker.execute({ requestId, request, layers });
  return persistBrokerResult({ auth, requestRow: row, request, result });
}

async function getOwnedRequest(auth: AuthContext, requestIdOrRowId: string): Promise<Record<string, unknown>> {
  const store = getStore();
  const row = (await store.getOne<Record<string, unknown>>("terminal_execution_requests", { id: requestIdOrRowId, org_id: auth.orgId })) ?? (await store.getOne<Record<string, unknown>>("terminal_execution_requests", { request_id: requestIdOrRowId, org_id: auth.orgId }));
  if (!row) throw new AppError("NOT_FOUND", "Terminal request not found.", 404);
  const editor = await getEditorSessionForOrg(auth.orgId, String(row.editor_session_id));
  if (editor.row.user_id !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "Terminal request belongs to another user.", 403);
  return row;
}

export async function getTerminalRequest(auth: AuthContext, requestId: string): Promise<Record<string, unknown>> {
  const row = await getOwnedRequest(auth, requestId);
  return { request: userView(row), auditAccess: "user-view-sanitized" };
}

export async function listTerminalRequests(auth: AuthContext, editorSessionId?: string | null): Promise<Array<Record<string, unknown>>> {
  const filter: Record<string, unknown> = { org_id: auth.orgId };
  if (editorSessionId) filter.editor_session_id = editorSessionId;
  const rows = await getStore().list<Record<string, unknown>>("terminal_execution_requests", filter, { orderBy: "created_at", ascending: false, limit: 100 });
  return rows.filter((row) => row.requested_by === auth.userId || auth.role !== "member").map(userView);
}

export async function cancelTerminalRequest(auth: AuthContext, requestId: string): Promise<Record<string, unknown>> {
  const row = await getOwnedRequest(auth, requestId);
  if (["succeeded", "failed", "timeout", "denied", "cancelled"].includes(String(row.status))) return userView(row);
  if (String(row.status) === "running") {
    const runtime = await resolveTerminalRuntime();
    if (runtime) {
      try {
        await runtime.cancel(String(row.request_id));
      } catch {
        // Mark cancelled regardless; runtime cleanup is tracked by worker.
      }
    }
  }
  const now = new Date().toISOString();
  const updated = (await getStore().updateRows("terminal_execution_requests", { id: row.id }, { status: "cancelled", finished_at: now, error_code: "CANCELLED", error_message: "Cancelled by user." }))[0] ?? row;
  await getStore().insertRow("terminal_execution_events", { org_id: auth.orgId, request_id: row.id, terminal_request_id: row.id, event_type: "cancelled", detail: { by: auth.userId } });
  await emitRuntimeEvent({ orgId: auth.orgId, eventType: "terminal.cancelled", aggregateType: "terminal_request", aggregateId: String(row.id), payload: {} });
  return userView(updated);
}

export async function approveTerminalRequest(input: { auth: AuthContext; requestId: string; reason?: string | null }): Promise<Record<string, unknown>> {
  const row = await getOwnedRequest(input.auth, input.requestId);
  if (String(row.status) !== "awaiting_approval") throw new AppError("CONFLICT", "Terminal request is not awaiting approval.", 409);
  if (String(row.requested_by ?? "") === input.auth.userId) {
    throw new AppError("FORBIDDEN", "Terminal requests must be approved by a different workspace owner or admin.", 403, { code: "SELF_APPROVAL_FORBIDDEN" });
  }
  if (!input.auth.isPlatformAdmin && input.auth.role !== "owner" && input.auth.role !== "admin") {
    throw new AppError("FORBIDDEN", "Only a workspace owner or admin can approve terminal requests.", 403);
  }
  const store = getStore();
  const request = validateTerminalRequest({
    editorSessionId: row.editor_session_id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    agentRunId: row.agent_run_id ?? undefined,
    operationCategory: row.operation_category,
    executable: row.executable,
    args: row.args ?? [],
    cwd: row.cwd,
    envProfile: row.env_profile ?? "sandbox",
    policyProfile: row.policy_profile,
    timeoutMs: Number(row.timeout_ms ?? 120000),
    policyVersion: Number(row.policy_version ?? 1),
  });
  await store.updateRows("terminal_execution_requests", { id: row.id }, { approved_by: input.auth.userId, status: "queued" });
  await store.insertRow("terminal_policy_decisions", { org_id: input.auth.orgId, terminal_request_id: row.id, request_id: row.request_id, request_payload: { executable: request.executable, args: request.args }, decision: "allow", code: "OK", reason: `Approved by ${input.auth.userId}: ${input.reason ?? "user approval"}`, profile_key: request.policyProfile, matched_rule: "user_approval", policy_version: request.policyVersion ?? 1, actor_user_id: input.auth.userId, metadata: {} });
  const runtime = await resolveTerminalRuntime();
  if (!runtime) {
    const now = new Date().toISOString();
    await store.updateRows("terminal_execution_requests", { id: row.id }, { status: "failed", finished_at: now, error_code: "TERMINAL_NOT_CONFIGURED", error_message: "The isolated terminal runtime is not configured." });
    throw new AppError("TERMINAL_NOT_CONFIGURED", "The isolated agent terminal runtime is not configured. Add AGENT_TERMINAL_RUNNER_URL and AGENT_TERMINAL_RUNNER_TOKEN or enable a sandbox adapter.", 503);
  }
  const profiles = await loadProfiles();
  const layers = await policyLayersFor(input.auth.orgId, String(row.editor_session_id), { userId: input.auth.userId, plan: input.auth.plan, projectId: String(row.project_id), policyProfile: String(row.policy_profile) });
  const broker = new TerminalExecutionBroker(runtime, { profiles, maxOutputBytes: 200_000 });
  const result = await broker.execute({ requestId: String(row.id), request, layers, approved: true });
  return persistBrokerResult({ auth: input.auth, requestRow: row, request, result });
}

export async function terminalRuntimeHealth(): Promise<{ configured: boolean; ok: boolean; detail: string }> {
  const runtime = await resolveTerminalRuntime().catch(() => null);
  if (!runtime) return { configured: false, ok: false, detail: "No sandbox adapter is enabled/healthy and AGENT_TERMINAL_RUNNER_URL / AGENT_TERMINAL_RUNNER_TOKEN are not configured." };
  try {
    const health = await runtime.health();
    return { configured: true, ok: health.ok, detail: `${runtime.name}: ${health.detail}` };
  } catch (error) {
    return { configured: true, ok: false, detail: error instanceof Error ? error.message : "unreachable" };
  }
}

export type { TerminalRequestInput };
