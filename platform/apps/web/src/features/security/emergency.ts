import { getSandboxProvider } from "@getlayers/sandbox";
import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { env } from "@/lib/env";
import {
  verifyTerminationState,
  type EmergencyActionResult,
  type PropagationEntry,
  type RevocationPort,
  terminateAgent,
  forceLogout,
  suspendAccount,
  isolateWorkspace,
} from "@getlayers/emergency-control";
import { requireReason, requireSecurityPermission, auditSecurity, emitRuntimeEvent } from "@/features/security/guard";
import { enqueueIncidentAlert } from "@/features/security/alerts";
import { ensurePhase36Seeds } from "@/features/phase36/bootstrap";

function nowIso(): string {
  return new Date().toISOString();
}

async function sessionIdsFor(orgId: string, userId: string | null, editorSessionId: string | null): Promise<string[]> {
  const rows = await getStore().list<Record<string, unknown>>("editor_sessions", { org_id: orgId }, { limit: 100_000 });
  return rows
    .filter((row) => {
      if (editorSessionId) return String(row.id) === editorSessionId;
      if (userId) return String(row.user_id) === userId;
      return true;
    })
    .map((row) => String(row.id));
}

async function createEmergencyIncident(input: { orgId: string; title: string; severity: "high" | "critical"; reason: string; eventId?: string | null; action: string; adminUserId: string | null; detail?: Record<string, unknown> }): Promise<Record<string, unknown>> {
  const store = getStore();
  const count = await store.count("security_incidents", { org_id: input.orgId });
  const incident = await store.insertRow("security_incidents", {
    org_id: input.orgId,
    incident_number: `SEC-${new Date().getUTCFullYear()}-${String(count + 1).padStart(5, "0")}`,
    severity: input.severity,
    status: "open",
    title: input.title,
    primary_event_id: input.eventId ?? null,
    assigned_admin_id: null,
    containment_status: input.action === "isolate_workspace" ? "quarantined" : "contained",
    resolution_summary: null,
    detection_reason: input.reason,
    recommended_action: "Review the emergency intervention and verify affected subsystems.",
    created_by: input.adminUserId,
    metadata: { emergencyAction: input.action, ...(input.detail ?? {}) },
  });
  await enqueueIncidentAlert({
    orgId: input.orgId,
    incidentId: String(incident.id),
    incidentNumber: String(incident.incident_number),
    severity: input.severity,
    detectionTimestamp: String(incident.created_at ?? nowIso()),
    userId: input.adminUserId,
    sessionId: null,
    projectId: null,
    agentId: null,
    eventCategory: "emergency_intervention",
    detectionExplanation: `${input.title}: ${input.reason}`,
    containmentStatus: String(incident.containment_status ?? "contained"),
    requiredAdministrativeAction: "Open the incident dashboard, review the emergency action and verify subsystem propagation.",
  });
  return incident;
}

export function createEmergencyPort(options: { preserveSnapshot?: boolean } = {}): RevocationPort {
  return {
    async revokeAuthorization(input) {
      const store = getStore();
      const ids = await sessionIdsFor(input.orgId, input.userId, input.editorSessionId);
      const now = nowIso();
      for (const id of ids) await store.updateRows("editor_session_permissions", { org_id: input.orgId, session_id: id }, { revoked_at: now });
      if (input.userId) {
        const account = await store.getOne<Record<string, unknown>>("account_security_states", { org_id: input.orgId, user_id: input.userId });
        if (account) await store.updateRows("account_security_states", { id: account.id }, { session_version: Number(account.session_version ?? 1) + 1 });
      }
    },
    async terminateSessions(input) {
      const store = getStore();
      const rows = await store.list<Record<string, unknown>>("editor_sessions", { org_id: input.orgId }, { limit: 500 });
      const affected = rows.filter((row) => {
        if (input.editorSessionId) return String(row.id) === input.editorSessionId;
        if (input.userId) return String(row.user_id) === input.userId;
        return true;
      });
      const terminatedSessionIds: string[] = [];
      const now = nowIso();
      for (const row of affected) {
        if (row.status === "TERMINATED") continue;
        await store.updateRows("editor_sessions", { id: row.id }, { status: "TERMINATED", terminated_at: now, termination_reason: input.reason, last_activity_at: now });
        await store.insertRow("editor_session_events", { org_id: input.orgId, session_id: row.id, event_type: "session.emergency_terminated", from_status: row.status ?? null, to_status: "TERMINATED", actor_user_id: null, detail: { reason: input.reason } });
        terminatedSessionIds.push(String(row.id));
      }
      return { terminatedSessionIds };
    },
    async cancelAgentRuns(input) {
      const store = getStore();
      const rows = await store.list<Record<string, unknown>>("agent_runs", { org_id: input.orgId }, { limit: 500 });
      const ids = new Set(await sessionIdsFor(input.orgId, input.userId, input.editorSessionId));
      let count = 0;
      for (const row of rows) {
        if (input.editorSessionId && String(row.session_id) !== input.editorSessionId) continue;
        if (!input.editorSessionId && input.userId && String(row.user_id) !== input.userId) continue;
        if (input.editorSessionId && !ids.has(String(row.session_id))) continue;
        if (!["queued", "running", "awaiting_approval"].includes(String(row.execution_status))) continue;
        await store.updateRows("agent_runs", { id: row.id }, { state: "CANCELLED", execution_status: "cancelled", finished_at: nowIso(), error: input.reason });
        count += 1;
      }
      return count;
    },
    async cancelTerminalRequests(input) {
      const store = getStore();
      const rows = await store.list<Record<string, unknown>>("terminal_execution_requests", { org_id: input.orgId }, { limit: 500 });
      const ids = new Set(await sessionIdsFor(input.orgId, input.userId, input.editorSessionId));
      let count = 0;
      for (const row of rows) {
        const match = input.editorSessionId ? String(row.editor_session_id) === input.editorSessionId : input.userId ? ids.has(String(row.editor_session_id)) : true;
        if (!match) continue;
        if (!["queued", "running", "awaiting_approval"].includes(String(row.status))) continue;
        await store.updateRows("terminal_execution_requests", { id: row.id }, { status: "cancelled", finished_at: nowIso(), error_code: "SESSION_TERMINATED", error_message: input.reason });
        await store.insertRow("terminal_execution_events", { org_id: input.orgId, request_id: row.id, event_type: "cancelled", detail: { reason: input.reason } });
        count += 1;
      }
      return count;
    },
    async destroyRuntime(input) {
      const store = getStore();
      const rows = await store.list<Record<string, unknown>>("agent_workspaces", { org_id: input.orgId }, { limit: 500 });
      const ids = new Set(await sessionIdsFor(input.orgId, input.userId, input.editorSessionId));
      const destroyedWorkspaceIds: string[] = [];
      const failures: string[] = [];
      for (const workspace of rows) {
        const match = input.editorSessionId ? String(workspace.session_id) === input.editorSessionId : input.userId ? ids.has(String(workspace.session_id)) : true;
        if (!match) continue;
        if (workspace.status === "DESTROYED") continue;
        if (options.preserveSnapshot !== false) {
          const files = await store.getProjectFiles(String(workspace.project_id)).catch(() => []);
          if (files.length > 0) {
            await store.insertRow("workspace_snapshots", {
              org_id: input.orgId,
              workspace_id: workspace.id,
              session_id: workspace.session_id,
              project_id: workspace.project_id,
              files: files.map((file) => ({ path: file.path, content: file.content })),
              content_hash: `snapshot:${files.length}:${workspace.id}`,
              byte_count: files.reduce((sum, file) => sum + file.content.length, 0),
              metadata: { reason: input.reason, preservedBeforeDestroy: true },
            });
          }
        }
        if (workspace.sandbox_handle_id) {
          try {
            await getSandboxProvider().destroy(String(workspace.sandbox_handle_id));
          } catch (error) {
            failures.push(`${String(workspace.sandbox_handle_id)}: ${error instanceof Error ? error.message.slice(0, 120) : "provider error"}`);
            continue;
          }
        }
        await store.updateRows("agent_workspaces", { id: workspace.id }, { status: "DESTROYED", destroyed_at: nowIso() });
        await store.insertRow("workspace_resource_events", { org_id: input.orgId, workspace_id: workspace.id, event_type: "workspace.emergency_destroyed", detail: { reason: input.reason } });
        destroyedWorkspaceIds.push(String(workspace.id));
      }
      if (failures.length > 0) {
        throw new Error(`Failed to destroy ${failures.length} sandbox(es): ${failures.join("; ").slice(0, 300)}`);
      }
      return { destroyedWorkspaceIds };
    },
    async closePreviewSessions(input) {
      const store = getStore();
      const rows = await store.list<Record<string, unknown>>("preview_sessions", { org_id: input.orgId }, { limit: 500 });
      const ids = new Set(await sessionIdsFor(input.orgId, input.userId, input.editorSessionId));
      let count = 0;
      for (const row of rows) {
        const match = input.editorSessionId ? String(row.editor_session_id) === input.editorSessionId : input.userId ? ids.has(String(row.editor_session_id)) : true;
        if (!match || row.closed_at) continue;
        await store.updateRows("preview_sessions", { id: row.id }, { browser_state: "closed", closed_at: nowIso() });
        await store.insertRow("preview_stream_events", { org_id: input.orgId, preview_session_id: row.id, event_type: "emergency_closed", detail: { reason: input.reason } });
        count += 1;
      }
      return count;
    },
    async revokeGrants(input) {
      const store = getStore();
      const now = nowIso();
      const ids = await sessionIdsFor(input.orgId, input.userId, input.editorSessionId);
      let mcp = 0;
      let connectors = 0;
      let permissions = 0;
      for (const id of ids) {
        const mcpRows = await store.list<Record<string, unknown>>("session_mcp_grants", { org_id: input.orgId, editor_session_id: id }, { limit: 100 });
        for (const row of mcpRows) if (!row.revoked_at) { await store.updateRows("session_mcp_grants", { id: row.id }, { revoked_at: now }); mcp += 1; }
        const connectorRows = await store.list<Record<string, unknown>>("session_connector_grants", { org_id: input.orgId, editor_session_id: id }, { limit: 100 });
        for (const row of connectorRows) if (!row.revoked_at) { await store.updateRows("session_connector_grants", { id: row.id }, { revoked_at: now }); connectors += 1; }
        const permissionRows = await store.list<Record<string, unknown>>("editor_session_permissions", { org_id: input.orgId, session_id: id }, { limit: 100 });
        for (const row of permissionRows) if (!row.revoked_at) { await store.updateRows("editor_session_permissions", { id: row.id }, { revoked_at: now }); permissions += 1; }
        await store.updateRows("agent_skill_assignments", { org_id: input.orgId, editor_session_id: id }, { revoked_at: now });
      }
      return { mcp, connectors, permissions };
    },
    async revokeTokens(input) {
      if (env.isDemoMode || !env.clerkSecretKey) {
        return { local: true, external: "not_applicable", detail: "Local/session capability revocation complete; Clerk identity provider not configured in demo mode." };
      }
      if (!input.userId) {
        return { local: true, external: "pending", detail: "Platform revocation complete; no specific user id was supplied for Clerk session revocation." };
      }
      try {
        const response = await fetch(`https://api.clerk.com/v1/sessions?user_id=${encodeURIComponent(input.userId)}&limit=100`, {
          headers: { Authorization: `Bearer ${env.clerkSecretKey}` },
          signal: AbortSignal.timeout(3_500),
        });
        if (!response.ok) throw new Error(`Clerk session list failed with HTTP ${response.status}`);
        const sessions = (await response.json().catch(() => [])) as Array<{ id?: string }>;
        const validSessions = (Array.isArray(sessions) ? sessions : []).filter((s) => Boolean(s?.id));
        const outcomes = await Promise.all(validSessions.map(async (session) => {
          const revoke = await fetch(`https://api.clerk.com/v1/sessions/${encodeURIComponent(String(session.id))}/revoke`, {
            method: "POST",
            headers: { Authorization: `Bearer ${env.clerkSecretKey}`, "Content-Type": "application/json" },
            body: "{}",
            signal: AbortSignal.timeout(3_500),
          });
          return revoke.ok;
        }));
        const revoked = outcomes.filter(Boolean).length;
        return { local: true, external: revoked === validSessions.length ? "complete" : "pending", detail: `Revoked ${revoked} Clerk session(s) for the user.` };
      } catch (error) {
        return { local: true, external: "pending", detail: error instanceof Error ? error.message.slice(0, 200) : "Clerk session revocation failed." };
      }
    },
    async suspendAccount(input) {
      const store = getStore();
      const existing = await store.getOne<Record<string, unknown>>("account_security_states", { org_id: input.orgId, user_id: input.userId });
      if (existing) {
        await store.updateRows("account_security_states", { id: existing.id }, { status: "suspended", reason: input.reason, suspended_at: nowIso(), resumed_at: null, resumed_by: null, session_version: Number(existing.session_version ?? 1) + 1 });
      } else {
        await store.insertRow("account_security_states", { org_id: input.orgId, user_id: input.userId, status: "suspended", reason: input.reason, suspended_at: nowIso(), resumed_at: null, resumed_by: null, session_version: 1, metadata: { dataPreserved: true } });
      }
    },
    async isolateWorkspace(input) {
      const store = getStore();
      const existing = await store.getOne<Record<string, unknown>>("workspace_security_states", { org_id: input.orgId });
      if (existing) {
        await store.updateRows("workspace_security_states", { id: existing.id }, { status: "quarantined", reason: input.reason, quarantined_at: nowIso(), restored_at: null, restored_by: null });
      } else {
        await store.insertRow("workspace_security_states", { org_id: input.orgId, status: "quarantined", reason: input.reason, quarantined_at: nowIso(), restored_at: null, restored_by: null, metadata: { dataPreserved: true } });
      }
    },
    async terminateGraphRuns(input) {
      await ensurePhase36Seeds();
      const { terminateGraphRunsForScope, verifyGraphTermination } = await import("@getlayers/agent-graph");
      const result = await terminateGraphRunsForScope({
        orgId: input.orgId,
        userId: input.userId,
        editorSessionId: input.editorSessionId,
        reason: input.reason,
      });
      let withinSla = result.withinSla;
      for (const threadId of result.terminatedThreadIds) {
        const verification = await verifyGraphTermination({ orgId: input.orgId, threadId });
        const verified =
          verification.status === "verified" &&
          verification.event === "graph_thread_terminated" &&
          (verification.propagationMs === null || verification.propagationMs <= 5000);
        if (!verified) withinSla = false;
      }
      return {
        event: result.terminatedThreadIds.length > 0 ? result.event : "not_applicable",
        terminatedRunIds: result.terminatedRunIds,
        terminatedThreadIds: result.terminatedThreadIds,
        withinSla,
      };
    },
  };
}

async function recordRevocation(input: { orgId: string; userId: string | null; editorSessionId: string | null; actorUserId: string | null; reason: string; result: EmergencyActionResult }): Promise<{ revocationIds: string[]; verificationIds: string[] }> {
  const store = getStore();
  const sessionIds = input.editorSessionId ? [input.editorSessionId] : await sessionIdsFor(input.orgId, input.userId, null);
  const targets = sessionIds.length > 0 ? sessionIds : [null];
  const revocationIds: string[] = [];
  const verificationIds: string[] = [];
  const now = nowIso();
  for (const sessionId of targets) {
    const subsystemMap: Record<string, string> = {};
    for (const entry of input.result.propagation) subsystemMap[entry.subsystem] = entry.status;
    const event = await store.insertRow("session_revocation_events", {
      org_id: input.orgId,
      user_id: input.userId,
      editor_session_id: sessionId,
      revocation_reason: input.reason,
      initiated_by: input.actorUserId,
      revocation_status: input.result.complete ? "complete" : "in_progress",
      propagation_status: input.result.complete ? "complete" : "pending",
      subsystems: subsystemMap,
      completed_at: input.result.complete ? now : null,
      metadata: { action: input.result.action, durationMs: input.result.durationMs, slaMs: input.result.slaMs, slaMet: input.result.slaMet, ...(input.result.graphTermination ? { graphTermination: input.result.graphTermination } : {}) },
    });
    revocationIds.push(String(event.id));
    for (const entry of input.result.propagation) {
      await store.insertRow("revocation_propagation", {
        org_id: input.orgId,
        revocation_event_id: event.id,
        subsystem: entry.subsystem,
        status: entry.status,
        acknowledged_at: entry.status === "complete" || entry.status === "not_applicable" ? now : null,
        detail: { ...(entry.detail ? { detail: entry.detail } : {}), source: "emergency_control" },
      });
    }
    if (sessionId) {
      const session = await store.getOne<Record<string, unknown>>("editor_sessions", { id: sessionId, org_id: input.orgId });
      const runs = await store.list<Record<string, unknown>>("agent_runs", { org_id: input.orgId, session_id: sessionId }, { limit: 200 });
      const terminal = await store.list<Record<string, unknown>>("terminal_execution_requests", { org_id: input.orgId, editor_session_id: sessionId }, { limit: 200 });
      const workspaces = await store.list<Record<string, unknown>>("agent_workspaces", { org_id: input.orgId, session_id: sessionId }, { limit: 50 });
      const previews = await store.list<Record<string, unknown>>("preview_sessions", { org_id: input.orgId, editor_session_id: sessionId }, { limit: 50 });
      const mcpGrants = await store.list<Record<string, unknown>>("session_mcp_grants", { org_id: input.orgId, editor_session_id: sessionId }, { limit: 100 });
      const connectorGrants = await store.list<Record<string, unknown>>("session_connector_grants", { org_id: input.orgId, editor_session_id: sessionId }, { limit: 100 });
      const agentStatus = input.result.propagation.find((entry) => entry.subsystem === "agent_runtime")?.status;
      const graphOk = input.result.graphTermination
        ? (input.result.graphTermination.event === "graph_thread_terminated" || input.result.graphTermination.event === "not_applicable") && input.result.graphTermination.withinSla
        : agentStatus !== "failed";
      const verified = verifyTerminationState({
        tokensRevoked: input.result.propagation.find((entry) => entry.subsystem === "external_identity")?.status !== "failed",
        graphTerminated: graphOk,
        sessionStatus: String(session?.status ?? "FAILED"),
        agentRunStatuses: runs.map((row) => String(row.state ?? row.execution_status ?? "")),
        terminalRequestStatuses: terminal.map((row) => String(row.status)),
        workspaceStatuses: workspaces.map((row) => String(row.status)),
        previewStatuses: previews.map((row) => String(row.browser_state)),
        mcpGrantRevoked: mcpGrants.every((row) => Boolean(row.revoked_at)),
        connectorGrantRevoked: connectorGrants.every((row) => Boolean(row.revoked_at)),
      });
      const verification = await store.insertRow("termination_verifications", {
        org_id: input.orgId,
        revocation_event_id: event.id,
        editor_session_id: sessionId,
        checks: verified.checks,
        status: verified.status,
        escalated: verified.status !== "verified" || !input.result.complete,
        duration_ms: input.result.durationMs,
        verified_at: now,
        metadata: { slaMet: input.result.slaMet },
      });
      verificationIds.push(String(verification.id));
    }
  }
  return { revocationIds, verificationIds };
}

export interface EmergencyExecutionResult {
  action: EmergencyActionResult["action"];
  orgId: string;
  editorSessionId: string | null;
  userId: string | null;
  reason: string;
  result: EmergencyActionResult;
  revocationIds: string[];
  verificationIds: string[];
  incidentId: string | null;
}

export async function performEmergencyAction(input: {
  action: EmergencyActionResult["action"];
  orgId: string;
  editorSessionId?: string | null;
  userId?: string | null;
  actorUserId: string | null;
  reason: string;
  suppressIncident?: boolean;
  slaMs?: number;
}): Promise<EmergencyExecutionResult> {
  const store = getStore();
  const port = createEmergencyPort();
  const baseOptions = {
    orgId: input.orgId,
    editorSessionId: input.editorSessionId ?? null,
    userId: input.userId ?? null,
    reason: input.reason,
    port,
    ...(input.slaMs ? { slaMs: input.slaMs } : {}),
  };
  let result: EmergencyActionResult;
  if (input.action === "terminate_agent") {
    result = await terminateAgent(baseOptions);
  } else if (input.action === "force_logout") {
    result = await forceLogout(baseOptions);
  } else if (input.action === "suspend_account") {
    if (!input.userId) throw new AppError("VALIDATION_ERROR", "userId is required to suspend an account.", 400);
    result = await suspendAccount({ ...baseOptions, userId: input.userId });
  } else {
    result = await isolateWorkspace(baseOptions);
  }
  const recorded = await recordRevocation({ orgId: input.orgId, userId: input.userId ?? null, editorSessionId: input.editorSessionId ?? null, actorUserId: input.actorUserId, reason: input.reason, result });
  let incidentId: string | null = null;
  if (!input.suppressIncident) {
    if (input.action === "isolate_workspace") {
      const incident = await createEmergencyIncident({ orgId: input.orgId, title: "Workspace quarantined by emergency intervention", severity: "high", reason: input.reason, action: input.action, adminUserId: input.actorUserId });
      incidentId = String(incident.id);
    } else if (!result.complete) {
      const incident = await createEmergencyIncident({
        orgId: input.orgId,
        title: `Emergency ${input.action.replace(/_/g, " ")} incomplete`,
        severity: "critical",
        reason: `Subsystems failed or missed SLA: ${result.failedSubsystems.join(", ") || "unknown"}. ${input.reason}`,
        action: input.action,
        adminUserId: input.actorUserId,
        detail: { failedSubsystems: result.failedSubsystems, durationMs: result.durationMs, slaMs: result.slaMs },
      });
      incidentId = String(incident.id);
    }
  }
  await auditSecurity({
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    action: `admin.emergency.${input.action}`,
    targetType: input.editorSessionId ? "editor_session" : input.userId ? "user" : "workspace",
    targetId: input.editorSessionId ?? input.userId ?? input.orgId,
    reason: input.reason,
    metadata: { action: input.action, complete: result.complete, durationMs: result.durationMs, slaMet: result.slaMet, failedSubsystems: result.failedSubsystems, revocationIds: recorded.revocationIds, incidentId, ...(result.graphTermination ? { graphTermination: result.graphTermination } : {}) },
  });
  await emitRuntimeEvent({ orgId: input.orgId, eventType: "admin.emergency_action.executed", aggregateType: "editor_session", aggregateId: input.editorSessionId ?? input.orgId, payload: { action: input.action, complete: result.complete, durationMs: result.durationMs } });
  await emitRuntimeEvent({ orgId: input.orgId, eventType: "security.session.revoked", aggregateType: "editor_session", aggregateId: input.editorSessionId ?? input.orgId, payload: { action: input.action } });
  return {
    action: input.action,
    orgId: input.orgId,
    editorSessionId: input.editorSessionId ?? null,
    userId: input.userId ?? null,
    reason: input.reason,
    result,
    revocationIds: recorded.revocationIds,
    verificationIds: recorded.verificationIds,
    incidentId,
  };
}

async function resolveOrgForUser(userId: string, orgId?: string | null): Promise<string> {
  if (orgId) return orgId;
  const memberships = await getStore().list<Record<string, unknown>>("organization_members", { user_id: userId }, { limit: 5 });
  const found = memberships[0]?.org_id;
  if (!found) throw new AppError("NOT_FOUND", "No workspace membership found for this user.", 404);
  return String(found);
}

export async function executeEmergencyAction(auth: AuthContext, input: { action: EmergencyActionResult["action"]; sessionId?: string | null; userId?: string | null; orgId?: string | null; reason: string }): Promise<EmergencyExecutionResult> {
  const permission = input.action === "terminate_agent" || input.action === "force_logout" ? "security.session.terminate" : input.action === "suspend_account" ? "security.account.suspend" : "security.workspace.isolate";
  await requireSecurityPermission(permission);
  const reason = requireReason(input.reason, "perform an emergency intervention", 4);
  const store = getStore();
  let orgId = input.orgId ?? null;
  let userId = input.userId ?? null;
  let editorSessionId = input.sessionId ?? null;
  if (editorSessionId) {
    const session = await store.getOne<Record<string, unknown>>("editor_sessions", { id: editorSessionId });
    if (!session) throw new AppError("NOT_FOUND", "Editor session not found.", 404);
    orgId = String(session.org_id);
    userId = userId ?? (session.user_id ? String(session.user_id) : null);
  }
  if (input.action === "suspend_account") {
    if (!userId) throw new AppError("VALIDATION_ERROR", "userId is required to suspend an account.", 400);
    orgId = await resolveOrgForUser(userId, orgId);
  }
  if (!orgId) throw new AppError("VALIDATION_ERROR", "An orgId, sessionId or userId target is required.", 400);
  if (auth.orgId !== orgId && !auth.isPlatformAdmin) throw new AppError("FORBIDDEN", "Target is outside your workspace.", 403);
  return performEmergencyAction({ action: input.action, orgId, editorSessionId, userId, actorUserId: auth.userId, reason });
}

export async function resumeAccount(input: { auth: AuthContext; userId: string; orgId?: string | null; reason: string }): Promise<{ resumed: true }> {
  await requireSecurityPermission("security.account.suspend");
  const reason = requireReason(input.reason, "resume an account");
  const orgId = await resolveOrgForUser(input.userId, input.orgId ?? null);
  const store = getStore();
  const state = await store.getOne<Record<string, unknown>>("account_security_states", { org_id: orgId, user_id: input.userId });
  if (!state) throw new AppError("NOT_FOUND", "Account security state not found.", 404);
  await store.updateRows("account_security_states", { id: state.id }, { status: "active", reason, resumed_by: input.auth.userId, resumed_at: nowIso(), session_version: Number(state.session_version ?? 1) + 1 });
  await auditSecurity({ actorUserId: input.auth.userId, orgId, action: "admin.security.account_resumed", targetType: "user", targetId: input.userId, reason, metadata: { dataPreserved: true } });
  return { resumed: true };
}

export async function restoreWorkspace(input: { auth: AuthContext; orgId: string; reason: string }): Promise<{ restored: true }> {
  await requireSecurityPermission("security.workspace.isolate");
  const reason = requireReason(input.reason, "restore a quarantined workspace");
  const store = getStore();
  const state = await store.getOne<Record<string, unknown>>("workspace_security_states", { org_id: input.orgId });
  if (!state) throw new AppError("NOT_FOUND", "Workspace security state not found.", 404);
  await store.updateRows("workspace_security_states", { id: state.id }, { status: "active", reason, restored_by: input.auth.userId, restored_at: nowIso() });
  await auditSecurity({ actorUserId: input.auth.userId, orgId: input.orgId, action: "admin.security.workspace_restored", targetType: "workspace", targetId: input.orgId, reason, metadata: { dataPreserved: true } });
  return { restored: true };
}

export async function verifyTerminations(input: { orgId?: string | null } = {}): Promise<{ checked: number; complete: number; incomplete: number; escalated: number }> {
  const store = getStore();
  const events = await store.list<Record<string, unknown>>("session_revocation_events", input.orgId ? { org_id: input.orgId } : {}, { limit: 100_000 });
  let checked = 0;
  let complete = 0;
  let incomplete = 0;
  let escalated = 0;
  for (const event of events) {
    const sessionId = event.editor_session_id ? String(event.editor_session_id) : null;
    const orgId = String(event.org_id);
    const session = sessionId ? await store.getOne<Record<string, unknown>>("editor_sessions", { id: sessionId, org_id: orgId }) : null;
    const runs = sessionId ? await store.list<Record<string, unknown>>("agent_runs", { org_id: orgId, session_id: sessionId }, { limit: 200 }) : [];
    const terminals = sessionId ? await store.list<Record<string, unknown>>("terminal_execution_requests", { org_id: orgId, editor_session_id: sessionId }, { limit: 200 }) : [];
    const workspaces = sessionId ? await store.list<Record<string, unknown>>("agent_workspaces", { org_id: orgId, session_id: sessionId }, { limit: 50 }) : [];
    const previews = sessionId ? await store.list<Record<string, unknown>>("preview_sessions", { org_id: orgId, editor_session_id: sessionId }, { limit: 50 }) : [];
    const mcp = sessionId ? await store.list<Record<string, unknown>>("session_mcp_grants", { org_id: orgId, editor_session_id: sessionId }, { limit: 100 }) : [];
    const connectors = sessionId ? await store.list<Record<string, unknown>>("session_connector_grants", { org_id: orgId, editor_session_id: sessionId }, { limit: 100 }) : [];
    if (!sessionId) continue;
    const verified = verifyTerminationState({
      sessionStatus: String(session?.status ?? "FAILED"),
      agentRunStatuses: runs.map((row) => String(row.state ?? row.execution_status ?? "")),
      terminalRequestStatuses: terminals.map((row) => String(row.status)),
      workspaceStatuses: workspaces.map((row) => String(row.status)),
      previewStatuses: previews.map((row) => String(row.browser_state)),
      mcpGrantRevoked: mcp.every((row) => Boolean(row.revoked_at)),
      connectorGrantRevoked: connectors.every((row) => Boolean(row.revoked_at)),
    });
    checked += 1;
    if (verified.status === "verified") {
      complete += 1;
      if (event.status !== "complete") await store.updateRows("session_revocation_events", { id: event.id }, { revocation_status: "complete", propagation_status: "complete", completed_at: nowIso() });
    } else {
      incomplete += 1;
      const existingVerification = await store.getOne<Record<string, unknown>>("termination_verifications", { org_id: orgId, revocation_event_id: event.id });
      if (existingVerification) {
        await store.updateRows("termination_verifications", { id: existingVerification.id }, { checks: verified.checks, status: "incomplete", verified_at: nowIso() });
        if (!existingVerification.escalated) {
          await store.updateRows("termination_verifications", { id: existingVerification.id }, { escalated: true });
          escalated += 1;
          if (!input.orgId) {
            await createEmergencyIncident({ orgId, title: "Session termination incomplete", severity: "critical", reason: "Termination verification did not confirm every subsystem within SLA.", action: "terminate_verification", adminUserId: null });
          }
        }
      }
    }
  }
  return { checked, complete, incomplete, escalated };
}
