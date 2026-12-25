import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { redactSecrets } from "@getlayers/context-security";
import {
  DEFAULT_RESPONSE_RULES,
  detectEvent,
  evaluateResponseRules,
  scoreEvent,
  canTransitionIncident,
  type IncidentStatus,
  type ResponseRule,
  type SecurityDetectionInput,
  type SecuritySeverity,
} from "@getlayers/threat-detection";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { requireReason, requireSecurityPermission, auditSecurity, emitRuntimeEvent, getGlobalControls, getSecuritySetting } from "@/features/security/guard";
import { acknowledgeIncidentAlerts, enqueueIncidentAlert } from "@/features/security/alerts";
import { performEmergencyAction } from "@/features/security/emergency";
import { ALL_SECURITY_PERMISSIONS, hasSecurityPermission, type SecurityPermission } from "@/lib/security-permissions";
import { env } from "@/lib/env";

function nowIso(): string {
  return new Date().toISOString();
}

async function loadResponseRules(orgId: string): Promise<ResponseRule[]> {
  const rows = await getStore().list<Record<string, unknown>>("security_response_rules", {}, { orderBy: "priority", ascending: true, limit: 100 });
  if (rows.length === 0) return DEFAULT_RESPONSE_RULES;
  void orgId;
  return rows.map((row) => ({
    key: String(row.key),
    category: String(row.category ?? "*"),
    minSeverity: String(row.min_severity ?? "informational") as SecuritySeverity,
    minConfidence: Number(row.min_confidence ?? 0.5),
    minRiskScore: Number(row.min_risk_score ?? 0),
    action: String(row.action ?? "log") as ResponseRule["action"],
    requireHuman: row.require_human !== false,
    priority: Number(row.priority ?? 100),
    active: row.active !== false,
  }));
}

async function nextIncidentNumber(orgId: string): Promise<string> {
  const count = await getStore().count("security_incidents", { org_id: orgId });
  return `SEC-${new Date().getUTCFullYear()}-${String(count + 1).padStart(5, "0")}`;
}

export interface SecurityEventInput extends SecurityDetectionInput {
  orgId: string;
  eventType: string;
  source?: string | null;
  editorSessionId?: string | null;
  agentRunId?: string | null;
  terminalRequestId?: string | null;
  projectId?: string | null;
  actorUserId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Single security event pipeline (Phase 32). Every terminal denial, network violation, agent misuse
 * or account anomaly enters here, is risk-scored against recent velocity, evaluated against response
 * rules, may auto-contain a critical session, and creates durable incidents + queued red alerts.
 */
export async function ingestSecurityEvent(input: SecurityEventInput): Promise<{
  event: Record<string, unknown>;
  assessment: Record<string, unknown>;
  response: Record<string, unknown>;
  incident: Record<string, unknown> | null;
}> {
  await ensureAgentSeed();
  const store = getStore();
  const detection = detectEvent({
    eventType: input.eventType,
    ...(input.category ? { category: input.category } : {}),
    ...(input.detail !== undefined ? { detail: input.detail } : {}),
    ...(input.toolName ? { toolName: input.toolName } : {}),
    ...(input.policyResult ? { policyResult: input.policyResult } : {}),
    ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
  });
  const now = Date.now();
  const recent = await store.list<Record<string, unknown>>("security_events", { org_id: input.orgId }, { orderBy: "created_at", ascending: false, limit: 500 });
  const recentMinute = recent.filter((row) => now - Date.parse(String(row.created_at ?? 0)) <= 60_000);
  const relevantDenials = recentMinute.filter((row) => {
    const sessionMatch = input.editorSessionId ? row.editor_session_id === input.editorSessionId : input.actorUserId ? row.actor_user_id === input.actorUserId : true;
    return sessionMatch && (row.policy_result === "denied" || row.policy_result === "blocked" || /blocked|denied|violation/i.test(String(row.event_type ?? "")));
  });
  const repeatedCategory = recent.filter((row) => row.category === detection.category && row.actor_user_id === (input.actorUserId ?? null)).length;
  const assessment = scoreEvent({ detection, recentDeniedCount: relevantDenials.length, repeatedCategoryCount: repeatedCategory });
  const rules = await loadResponseRules(input.orgId);
  const response = evaluateResponseRules(assessment, detection.category, rules);

  const event = await store.insertRow("security_events", {
    org_id: input.orgId,
    event_type: input.eventType,
    category: detection.category,
    severity: assessment.severity,
    source: input.source ?? "runtime",
    editor_session_id: input.editorSessionId ?? null,
    agent_run_id: input.agentRunId ?? null,
    terminal_request_id: input.terminalRequestId ?? null,
    project_id: input.projectId ?? null,
    tool_name: input.toolName ?? null,
    policy_result: input.policyResult ?? null,
    detail: typeof input.detail === "string" ? { text: redactSecrets(input.detail).text } : redactDeep(input.detail ?? {}),
    detection_reason: assessment.reason,
    confidence: assessment.confidence,
    risk_score: assessment.riskScore,
    recommended_response: assessment.recommendedResponse,
    containment_status: "none",
    actor_user_id: input.actorUserId ?? null,
    occurred_at: nowIso(),
    metadata: redactDeep(input.metadata ?? {}),
  });
  const eventId = String(event.id);
  await emitRuntimeEvent({ orgId: input.orgId, eventType: "security.event.detected", aggregateType: "security_event", aggregateId: eventId, payload: { eventType: input.eventType, category: detection.category, severity: assessment.severity, riskScore: assessment.riskScore } });
  await store.insertRow("security_risk_assessments", {
    org_id: input.orgId,
    security_event_id: eventId,
    category: detection.category,
    severity: assessment.severity,
    risk_score: assessment.riskScore,
    confidence: assessment.confidence,
    detection_reason: assessment.reason,
    signals: assessment.signals,
    recommended_response: assessment.recommendedResponse,
    evaluated_at: nowIso(),
  });

  let containmentStatus = "none";
  if (response.autoContain && input.editorSessionId) {
    try {
      await performEmergencyAction({
        action: "terminate_agent",
        orgId: input.orgId,
        editorSessionId: input.editorSessionId,
        actorUserId: null,
        reason: `Automatic containment for ${input.eventType}: ${assessment.reason}`,
        suppressIncident: true,
      });
      containmentStatus = "auto_contained";
      await emitRuntimeEvent({ orgId: input.orgId, eventType: "security.session.contained", aggregateType: "editor_session", aggregateId: input.editorSessionId, payload: { eventId, eventType: input.eventType, reason: "auto_contain" } });
    } catch {
      containmentStatus = "containment_failed";
    }
  } else if (response.action === "restrict") {
    containmentStatus = "restricted";
  }
  if (containmentStatus !== "none") {
    await store.updateRows("security_events", { id: eventId }, { containment_status: containmentStatus });
  }

  let incident: Record<string, unknown> | null = null;
  if (response.createIncident) {
    incident = await store.insertRow("security_incidents", {
      org_id: input.orgId,
      incident_number: await nextIncidentNumber(input.orgId),
      severity: assessment.severity,
      status: "open",
      title: `${detection.category.replace(/_/g, " ")}: ${input.eventType}`,
      primary_event_id: eventId,
      assigned_admin_id: null,
      containment_status: containmentStatus,
      resolution_summary: null,
      detection_reason: assessment.reason,
      recommended_action: assessment.recommendedResponse,
      created_by: null,
      metadata: { signals: assessment.signals, riskScore: assessment.riskScore, confidence: assessment.confidence, recommendedResponse: assessment.recommendedResponse, autoContain: response.autoContain },
    });
    const incidentId = String(incident.id);
    await emitRuntimeEvent({ orgId: input.orgId, eventType: "security.incident.created", aggregateType: "security_incident", aggregateId: incidentId, payload: { incidentNumber: String(incident.incident_number), severity: assessment.severity, eventId } });
    if (assessment.severity === "high" || assessment.severity === "critical") {
      await enqueueIncidentAlert({
        orgId: input.orgId,
        incidentId,
        incidentNumber: String(incident.incident_number),
        severity: assessment.severity,
        detectionTimestamp: String(incident.created_at ?? nowIso()),
        userId: input.actorUserId ?? null,
        sessionId: input.editorSessionId ?? null,
        projectId: input.projectId ?? null,
        agentId: input.agentRunId ?? null,
        eventCategory: detection.category,
        detectionExplanation: assessment.reason,
        containmentStatus,
        requiredAdministrativeAction: assessment.recommendedResponse === "auto_contain" ? "Verify containment, inspect the session timeline and resolve the incident." : "Investigate the triggering event, decide on containment and resolve the incident.",
      });
    }
  }
  return { event, assessment: { ...assessment }, response: { ...response }, incident };
}

function redactDeep(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === "string") out[key] = redactSecrets(val).text.slice(0, 2000);
    else if (typeof val === "number" || typeof val === "boolean" || val === null) out[key] = val;
    else if (Array.isArray(val)) out[key] = val.slice(0, 20).map((item) => (typeof item === "string" ? redactSecrets(item).text.slice(0, 500) : typeof item === "number" || typeof item === "boolean" || item === null ? item : "[object]"));
    else if (typeof val === "object") out[key] = redactDeep(val);
  }
  return out;
}

export async function listSecurityEvents(orgId: string, options: { limit?: number; severity?: string | null; category?: string | null; sessionId?: string | null } = {}): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const filter: Record<string, unknown> = { org_id: orgId };
  if (options.severity) filter.severity = options.severity;
  if (options.category) filter.category = options.category;
  if (options.sessionId) filter.editor_session_id = options.sessionId;
  const rows = await getStore().list<Record<string, unknown>>("security_events", filter, { orderBy: "created_at", ascending: false, limit: options.limit ?? 100 });
  return rows.map((row) => ({ ...row, detail: redactDeep(row.detail ?? {}) }));
}

export async function listSecurityIncidents(orgId?: string | null, options: { status?: string | null; limit?: number } = {}): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const filter: Record<string, unknown> = {};
  if (orgId) filter.org_id = orgId;
  if (options.status) filter.status = options.status;
  return getStore().list<Record<string, unknown>>("security_incidents", filter, { orderBy: "created_at", ascending: false, limit: options.limit ?? 200 });
}

export async function getSecurityIncident(orgId: string, incidentId: string): Promise<Record<string, unknown>> {
  const store = getStore();
  const incident = await store.getOne<Record<string, unknown>>("security_incidents", { id: incidentId, org_id: orgId });
  if (!incident) throw new AppError("NOT_FOUND", "Security incident not found.", 404);
  const [events, alerts, interventions, revocations] = await Promise.all([
    store.list<Record<string, unknown>>("security_events", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("security_alert_deliveries", { org_id: orgId, incident_id: incidentId }, { limit: 100 }),
    store.list<Record<string, unknown>>("admin_security_interventions", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("session_revocation_events", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  let primaryEvent: Record<string, unknown> | null = null;
  if (incident.primary_event_id) {
    primaryEvent = events.find((event) => String(event.id) === String(incident.primary_event_id)) ?? null;
    if (primaryEvent) primaryEvent = { ...primaryEvent, detail: redactDeep(primaryEvent.detail ?? {}) };
  }
  return {
    incident,
    primaryEvent,
    alerts,
    interventions,
    revocations,
  };
}

const INCIDENT_ACTION_TARGET: Record<string, IncidentStatus> = {
  acknowledge: "investigating",
  investigate: "investigating",
  contain: "contained",
  resolve: "resolved",
  false_positive: "false_positive",
  reopen: "reopened",
};

export async function updateSecurityIncident(input: {
  auth: AuthContext;
  orgId?: string | null;
  incidentId: string;
  action: "acknowledge" | "investigate" | "contain" | "resolve" | "false_positive" | "reopen" | "assign";
  reason: string;
  assignedAdminId?: string | null;
  resolution?: string | null;
}): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.incident.resolve");
  const store = getStore();
  const incident = await store.getOne<Record<string, unknown>>("security_incidents", { id: input.incidentId });
  if (!incident) throw new AppError("NOT_FOUND", "Security incident not found.", 404);
  const orgId = String(incident.org_id);
  if (input.orgId && input.orgId !== orgId) throw new AppError("FORBIDDEN", "Incident belongs to another workspace.", 403);
  const reason = input.action === "assign" && input.reason.trim().length === 0 ? "Assign incident investigator" : requireReason(input.reason, "update a security incident", input.action === "reopen" || input.action === "assign" ? 2 : 4);
  const currentStatus = String(incident.status) as IncidentStatus;
  const now = nowIso();
  const patch: Record<string, unknown> = { metadata: { ...((incident.metadata as Record<string, unknown> | undefined) ?? {}), lastAction: input.action, lastActor: input.auth.userId, lastReason: reason } };
  if (input.action === "assign") {
    patch.assigned_admin_id = input.assignedAdminId ?? input.auth.userId;
    if (currentStatus === "open") patch.status = "investigating";
  } else {
    const target = INCIDENT_ACTION_TARGET[input.action]!;
    if (!canTransitionIncident(currentStatus, target)) throw new AppError("CONFLICT", `Incident cannot transition from ${currentStatus} to ${target}.`, 409);
    patch.status = target;
    if (input.action === "acknowledge") {
      patch.assigned_admin_id = incident.assigned_admin_id ?? input.auth.userId;
      patch.acknowledged_at = now;
    }
    if (input.action === "investigate") {
      patch.assigned_admin_id = incident.assigned_admin_id ?? input.auth.userId;
      patch.acknowledged_at = incident.acknowledged_at ?? now;
    }
    if (input.action === "contain") {
      patch.containment_status = "contained";
      patch.contained_at = now;
      await store.updateRows("security_events", { id: incident.primary_event_id ?? "", org_id: orgId }, { containment_status: "contained" }).catch(() => undefined);
    }
    if (input.action === "resolve") {
      patch.resolution_summary = input.resolution?.trim() || reason;
      patch.resolved_at = now;
      if (currentStatus !== "contained") patch.containment_status = "contained";
    }
    if (input.action === "false_positive") {
      patch.resolution_summary = input.resolution?.trim() || reason;
      patch.resolved_at = now;
    }
    if (input.action === "reopen") {
      patch.resolved_at = null;
      patch.status = "reopened";
    }
  }
  const updated = (await store.updateRows("security_incidents", { id: input.incidentId }, patch))[0] ?? incident;
  await auditSecurity({ actorUserId: input.auth.userId, orgId, action: `admin.security.incident_${input.action}`, targetType: "security_incident", targetId: input.incidentId, reason, metadata: { fromStatus: currentStatus, toStatus: patch.status ?? currentStatus, assignedAdminId: patch.assigned_admin_id ?? null } });
  let alertsAcknowledged = 0;
  if (["acknowledge", "investigate", "contain", "resolve"].includes(input.action)) alertsAcknowledged = await acknowledgeIncidentAlerts(orgId, input.incidentId);
  await store.insertRow("admin_security_interventions", { admin_user_id: input.auth.userId, action: `incident_${input.action}`, target_type: "security_incident", target_id: input.incidentId, reason, outcome: String(updated.status ?? ""), detail: { alertsAcknowledged, assignedAdminId: patch.assigned_admin_id ?? null } });
  return { ...updated, alertsAcknowledged };
}

export async function getSecurityOverview(): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const store = getStore();
  const [sessions, runs, terminals, workspaces, events, incidents, revocations, accountStates, alerts, incidentsList] = await Promise.all([
    store.list<Record<string, unknown>>("editor_sessions", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("agent_runs", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("terminal_execution_requests", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("agent_workspaces", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("security_events", {}, { orderBy: "created_at", ascending: false, limit: 1000 }),
    store.list<Record<string, unknown>>("security_incidents", {}, { orderBy: "created_at", ascending: false, limit: 500 }),
    store.list<Record<string, unknown>>("session_revocation_events", {}, { limit: 500 }),
    store.list<Record<string, unknown>>("account_security_states", { status: "suspended" }, { limit: 500 }),
    store.list<Record<string, unknown>>("security_alert_deliveries", { status: "failed" }, { limit: 500 }),
    store.list<Record<string, unknown>>("security_incidents", {}, { orderBy: "created_at", ascending: false, limit: 10 }),
  ]);
  const activeSessions = sessions.filter((s) => ["ACTIVE", "AUTHORIZED", "IDLE", "RECONNECTING"].includes(String(s.status)));
  const activeRuns = runs.filter((r) => ["queued", "running", "awaiting_approval"].includes(String(r.execution_status)));
  const activeTerminals = terminals.filter((t) => ["queued", "running", "awaiting_approval"].includes(String(t.status)));
  const activeWorkspaces = workspaces.filter((w) => ["PROVISIONING", "READY", "ACTIVE", "DEGRADED", "RESTRICTED"].includes(String(w.status)));
  const blockedCommands = terminals.filter((t) => ["denied", "blocked"].includes(String(t.status))) .length + events.filter((e) => ["terminal.blocked", "terminal.requested.blocked"].includes(String(e.event_type)) || e.policy_result === "denied").length;
  const policyViolations = events.filter((e) => e.policy_result === "denied" || e.policy_result === "blocked").length;
  const networkViolations = events.filter((e) => e.category === "network_abuse" || /egress|network/i.test(String(e.event_type))).length;
  const failedAuth = events.filter((e) => /auth_failed|login_failed|authentication_failed/i.test(String(e.event_type))).length;
  const revokedTokens = revocations.filter((r) => ["complete", "in_progress"].includes(String(r.revocation_status))).length;
  const unresolvedHighAlerts = incidents.filter((i) => ["high", "critical"].includes(String(i.severity)) && ["open", "investigating", "reopened"].includes(String(i.status))).length;
  return {
    generatedAt: nowIso(),
    activeEditorSessions: activeSessions.length,
    activeAiAgents: activeRuns.length,
    activeTerminalExecutions: activeTerminals.length,
    activeWorkspaces: activeWorkspaces.length,
    suspiciousSessions: sessions.filter((s) => Number(s.risk_score ?? 0) >= 60 || s.status === "RESTRICTED").length,
    blockedCommands,
    policyViolations,
    unusualNetworkAccessAttempts: networkViolations,
    failedAuthentication: failedAuth,
    revokedTokens,
    suspendedAccounts: accountStates.length,
    activeSecurityIncidents: incidents.filter((i) => ["open", "investigating", "contained", "reopened"].includes(String(i.status))).length,
    unresolvedHighSeverityAlerts: unresolvedHighAlerts,
    failedAlertDeliveries: alerts.length,
    recentIncidents: incidentsList,
    recentEvents: events.slice(0, 20).map((event) => ({ ...event, detail: redactDeep(event.detail ?? {}) })),
  };
}

export async function listLiveSessions(): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const store = getStore();
  const [sessions, profiles, projects, workspaces, runs, terminals, previews, events] = await Promise.all([
    store.list<Record<string, unknown>>("editor_sessions", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("profiles", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("projects", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("agent_workspaces", {}, { limit: 500 }),
    store.list<Record<string, unknown>>("agent_runs", {}, { orderBy: "created_at", ascending: false, limit: 1000 }),
    store.list<Record<string, unknown>>("terminal_execution_requests", {}, { orderBy: "created_at", ascending: false, limit: 1000 }),
    store.list<Record<string, unknown>>("preview_sessions", {}, { orderBy: "created_at", ascending: false, limit: 500 }),
    store.list<Record<string, unknown>>("security_events", {}, { orderBy: "created_at", ascending: false, limit: 1000 }),
  ]);
  const profilesByUser = new Map(profiles.map((p) => [String(p.id), p]));
  const projectBy = new Map(projects.map((p) => [String(p.id), p]));
  const orgStates = await store.list<Record<string, unknown>>("account_security_states", {}, { limit: 500 });
  return sessions.map((session) => {
    const id = String(session.id);
    const workspace = workspaces.find((w) => String(w.session_id) === id) ?? null;
    const sessionRuns = runs.filter((r) => String(r.session_id) === id);
    const latestRun = sessionRuns[0] ?? null;
    const sessionTerminals = terminals.filter((t) => String(t.editor_session_id) === id);
    const sessionPreviews = previews.filter((p) => String(p.editor_session_id) === id);
    const sessionEvents = events.filter((e) => String(e.editor_session_id) === id);
    const profile = profilesByUser.get(String(session.user_id));
    const project = projectBy.get(String(session.project_id));
    const account = orgStates.find((s) => String(s.user_id) === String(session.user_id) && String(s.org_id) === String(session.org_id));
    const maxRisk = Math.max(Number(session.risk_score ?? 0), ...sessionEvents.map((e) => Number(e.risk_score ?? 0)), 0);
    return {
      sessionId: id,
      orgId: String(session.org_id),
      userId: String(session.user_id),
      userEmail: profile?.email ?? null,
      accountStatus: account ? String(account.status) : "active",
      projectId: String(session.project_id),
      projectName: project?.name ?? null,
      workspaceId: workspace ? String(workspace.id) : null,
      workspaceStatus: workspace ? String(workspace.status) : null,
      modelConfigId: session.model_config_id ?? null,
      agentStatus: latestRun ? String(latestRun.state ?? latestRun.execution_status) : String(session.agent_status ?? "idle"),
      runtimeIdentity: session.runtime_identity ?? null,
      status: String(session.status),
      startedAt: session.started_at ?? session.created_at ?? null,
      lastActivityAt: session.last_activity_at ?? null,
      durationMs: session.started_at ? Date.now() - Date.parse(String(session.started_at)) : null,
      terminalStatus: sessionTerminals.some((t) => ["queued", "running"].includes(String(t.status))) ? "running" : sessionTerminals.length > 0 ? "idle" : "none",
      previewStatus: sessionPreviews.find((p) => !p.closed_at) ? String(sessionPreviews.find((p) => !p.closed_at)?.browser_state) : "none",
      connectorActivity: sessionEvents.some((e) => /connector/.test(String(e.event_type))) ? "active" : "none",
      currentOperation: latestRun ? `agent:${String(latestRun.task_type)}:${String(latestRun.state)}` : "idle",
      resourceConsumption: workspace?.resource_profile ?? {},
      riskScore: maxRisk,
      lastSecurityEvent: sessionEvents[0] ? String(sessionEvents[0].event_type) : null,
      securityStatus: maxRisk >= 60 ? "suspicious" : account?.status === "suspended" ? "suspended" : session.status === "TERMINATED" ? "terminated" : "normal",
      totalAgentRuns: sessionRuns.length,
      totalTerminalRequests: sessionTerminals.length,
      totalSecurityEvents: sessionEvents.length,
    };
  });
}

export async function getSessionInvestigation(input: { orgId: string; sessionId: string; includeDetails: boolean }): Promise<Record<string, unknown>> {
  const store = getStore();
  const session = await store.getOne<Record<string, unknown>>("editor_sessions", { id: input.sessionId, org_id: input.orgId });
  if (!session) throw new AppError("NOT_FOUND", "Editor session not found.", 404);
  const [events, permissions, runs, terminals, previews, grants, connectorGrants, securityEvents, snapshotRows] = await Promise.all([
    store.list<Record<string, unknown>>("editor_session_events", { org_id: input.orgId, session_id: input.sessionId }, { orderBy: "created_at", ascending: true, limit: 200 }),
    store.list<Record<string, unknown>>("editor_session_permissions", { org_id: input.orgId, session_id: input.sessionId }, { limit: 100 }),
    store.list<Record<string, unknown>>("agent_runs", { org_id: input.orgId, session_id: input.sessionId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("terminal_execution_requests", { org_id: input.orgId, editor_session_id: input.sessionId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("preview_sessions", { org_id: input.orgId, editor_session_id: input.sessionId }, { orderBy: "created_at", ascending: false, limit: 50 }),
    store.list<Record<string, unknown>>("session_mcp_grants", { org_id: input.orgId, editor_session_id: input.sessionId }, { limit: 100 }),
    store.list<Record<string, unknown>>("session_connector_grants", { org_id: input.orgId, editor_session_id: input.sessionId }, { limit: 100 }),
    store.list<Record<string, unknown>>("security_events", { org_id: input.orgId, editor_session_id: input.sessionId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("workspace_snapshots", { org_id: input.orgId, session_id: input.sessionId }, { limit: 20 }),
  ]);
  const runDetails: Array<Record<string, unknown>> = [];
  for (const run of runs) {
    const [steps, toolCalls] = await Promise.all([
      store.list<Record<string, unknown>>("agent_steps", { org_id: input.orgId, run_id: run.id }, { orderBy: "step_number", ascending: true, limit: 100 }),
      store.list<Record<string, unknown>>("agent_tool_calls", { org_id: input.orgId, run_id: run.id }, { orderBy: "created_at", ascending: true, limit: 100 }),
    ]);
    runDetails.push({ ...run, steps, toolCalls: input.includeDetails ? toolCalls : toolCalls.map((call) => ({ id: call.id, tool_name: call.tool_name, policy_result: call.policy_result, result_summary: call.result_summary, created_at: call.created_at })) });
  }
  return {
    session,
    events,
    permissions,
    agentRuns: runDetails,
    terminalRequests: terminals.map((request) => ({ id: request.id, requestId: request.request_id, operationCategory: request.operation_category, executable: request.executable, args: input.includeDetails ? request.args : undefined, cwd: request.cwd, policyProfile: request.policy_profile, status: request.status, exitCode: request.exit_code, durationMs: request.duration_ms, policyVersion: request.policy_version, resultSummary: request.result_summary, errorCode: request.error_code, createdAt: request.created_at })),
    previewSessions: previews.map((p) => ({ id: p.id, browserState: p.browser_state, viewport: p.viewport, createdAt: p.created_at, closedAt: p.closed_at, expiresAt: p.expires_at })),
    mcpGrants: grants,
    connectorGrants: connectorGrants,
    securityEvents: securityEvents.map((event) => ({ ...event, detail: redactDeep(event.detail ?? {}) })),
    snapshots: snapshotRows.map((s) => ({ id: s.id, contentHash: s.content_hash, byteCount: s.byte_count, metadata: s.metadata, createdAt: s.created_at })),
  };
}

export async function listBlockedOperations(orgId?: string | null): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const filter: Record<string, unknown> = {};
  if (orgId) filter.org_id = orgId;
  const events = await getStore().list<Record<string, unknown>>("security_events", filter, { orderBy: "created_at", ascending: false, limit: 500 });
  return events
    .filter((event) => event.policy_result === "denied" || event.policy_result === "blocked" || /blocked|denied|violation|prohibited/i.test(String(event.event_type)))
    .slice(0, 200)
    .map((event) => ({ id: event.id, orgId: event.org_id, eventType: event.event_type, category: event.category, severity: event.severity, reason: event.detection_reason, sessionId: event.editor_session_id, userId: event.actor_user_id, toolName: event.tool_name, policyResult: event.policy_result, riskScore: event.risk_score, createdAt: event.created_at }));
}

export async function listRevocations(orgId?: string | null): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const store = getStore();
  const filter: Record<string, unknown> = {};
  if (orgId) filter.org_id = orgId;
  const events = await store.list<Record<string, unknown>>("session_revocation_events", filter, { orderBy: "created_at", ascending: false, limit: 200 });
  const propagation = await store.list<Record<string, unknown>>("revocation_propagation", orgId ? { org_id: orgId } : {}, { limit: 1000 });
  const verifications = await store.list<Record<string, unknown>>("termination_verifications", orgId ? { org_id: orgId } : {}, { limit: 500 });
  return events.map((event) => ({
    ...event,
    propagation: propagation.filter((entry) => String(entry.revocation_event_id) === String(event.id)),
    verification: verifications.find((v) => String(v.revocation_event_id) === String(event.id)) ?? null,
  }));
}

export async function listTerminalInspector(orgId?: string | null): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const store = getStore();
  const filter: Record<string, unknown> = {};
  if (orgId) filter.org_id = orgId;
  const [requests, decisions, events] = await Promise.all([
    store.list<Record<string, unknown>>("terminal_execution_requests", filter, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("terminal_policy_decisions", filter, { limit: 1000 }),
    store.list<Record<string, unknown>>("terminal_execution_events", filter, { orderBy: "occurred_at", ascending: false, limit: 1000 }),
  ]);
  return requests.map((request) => ({
    ...request,
    raw_output_ref: undefined,
    policyDecisions: decisions.filter((d) => String(d.terminal_request_id) === String(request.id) || (request.request_id && String(d.request_id) === String(request.request_id))),
    events: events.filter((e) => String(e.request_id) === String(request.id) || (e.terminal_request_id && String(e.terminal_request_id) === String(request.id))).map((e) => ({ ...e, redacted_output: e.redacted_output ? redactSecrets(String(e.redacted_output)).text : null })),
  }));
}

export async function listSecurityAudit(): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const rows = await getStore().list<Record<string, unknown>>("audit_logs", {}, { orderBy: "created_at", ascending: false, limit: 1000 });
  return rows.filter((row) => /security|emergency|session\.|incident|break_glass|changeset/i.test(`${String(row.action ?? "")} ${String(row.resource_type ?? "")}`)).slice(0, 300);
}

export async function getSecurityPolicyView(): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const store = getStore();
    const [rules, settings, profiles, controls, thresholds, recipients, usageLimits] = await Promise.all([
    store.list<Record<string, unknown>>("security_response_rules", {}, { orderBy: "priority", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("security_policy_settings", {}, { orderBy: "key", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("terminal_execution_profiles", {}, { orderBy: "priority", ascending: true, limit: 100 }),
    getGlobalControls(),
    getSecuritySetting<Record<string, unknown>>("security.risk_thresholds", { low: 20, high: 60, critical: 85 }),
    store.list<Record<string, unknown>>("security_alert_recipients", {}, { orderBy: "escalation_priority", ascending: true, limit: 100 }),
    getSecuritySetting<Record<string, unknown>>("security.usage_limits", {}),
  ]);
  return { rules, settings, terminalProfiles: profiles, globalControls: controls, riskThresholds: thresholds, usageLimits, alertRecipients: recipients, alertWebhookConfigured: Boolean(env.securityAlertWebhookUrl && env.securityAlertWebhookToken) };
}

export async function updateSecurityRule(input: { auth: AuthContext; id: string; patch: Record<string, unknown>; reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.policy.manage");
  const reason = requireReason(input.reason, "update a security response rule");
  const store = getStore();
  const rule = await store.getOne<Record<string, unknown>>("security_response_rules", { id: input.id });
  if (!rule) throw new AppError("NOT_FOUND", "Security response rule not found.", 404);
  const allowedPatch: Record<string, unknown> = {};
  for (const key of ["category", "min_severity", "min_confidence", "min_risk_score", "action", "require_human", "priority", "active"]) {
    if (input.patch[key] !== undefined) allowedPatch[key] = input.patch[key];
  }
  const updated = (await store.updateRows("security_response_rules", { id: input.id }, allowedPatch))[0] ?? rule;
  await store.insertRow("configuration_change_events", { key: `security_rule:${input.id}`, before: rule, after: updated, actor_user_id: input.auth.userId });
  await auditSecurity({ actorUserId: input.auth.userId, action: "admin.security.response_rule_updated", targetType: "security_response_rule", targetId: input.id, reason, metadata: { ruleKey: rule.key } });
  return updated;
}

export async function updateTerminalProfile(input: { auth: AuthContext; id: string; patch: Record<string, unknown>; reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("agent.terminal_policy.manage");
  const reason = requireReason(input.reason, "update a terminal policy profile");
  const store = getStore();
  const profile = await store.getOne<Record<string, unknown>>("terminal_execution_profiles", { id: input.id });
  if (!profile) throw new AppError("NOT_FOUND", "Terminal profile not found.", 404);
  const allowedPatch: Record<string, unknown> = {};
  for (const key of ["name", "description", "allowed_executables", "allowed_operations", "arg_constraints", "cwd_constraint", "max_timeout_ms", "max_cpu_ms", "max_memory_mb", "network_egress_allowed", "approval_required", "priority", "active", "metadata"]) {
    if (input.patch[key] !== undefined) allowedPatch[key] = input.patch[key];
  }
  allowedPatch.version = Number(profile.version ?? 1) + (Object.keys(allowedPatch).length > 0 ? 1 : 0);
  const updated = (await store.updateRows("terminal_execution_profiles", { id: input.id }, allowedPatch))[0] ?? profile;
  await store.insertRow("configuration_change_events", { key: `terminal_profile:${profile.key}`, before: profile, after: updated, actor_user_id: input.auth.userId });
  await auditSecurity({ actorUserId: input.auth.userId, action: "admin.security.terminal_profile_updated", targetType: "terminal_execution_profile", targetId: input.id, reason, metadata: { profileKey: profile.key } });
  return updated;
}

export async function createTerminalProfile(input: { auth: AuthContext; profile: Record<string, unknown>; reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("agent.terminal_policy.manage");
  const reason = requireReason(input.reason, "create a terminal policy profile");
  const store = getStore();
  const key = String(input.profile.key ?? "").trim();
  if (!/^[a-z0-9_-]{2,60}$/.test(key)) throw new AppError("VALIDATION_ERROR", "Profile key must be 2-60 lowercase letters, numbers, underscores or hyphens.", 400);
  const existing = await store.getOne<Record<string, unknown>>("terminal_execution_profiles", { key });
  if (existing) throw new AppError("CONFLICT", "A terminal profile with this key already exists.", 409);
  const row = await store.insertRow("terminal_execution_profiles", {
    key,
    name: String(input.profile.name ?? key),
    description: String(input.profile.description ?? ""),
    allowed_executables: Array.isArray(input.profile.allowed_executables) ? input.profile.allowed_executables : [],
    allowed_operations: Array.isArray(input.profile.allowed_operations) ? input.profile.allowed_operations : [],
    arg_constraints: input.profile.arg_constraints ?? {},
    cwd_constraint: String(input.profile.cwd_constraint ?? "/workspace"),
    max_timeout_ms: Number(input.profile.max_timeout_ms ?? 300000),
    max_cpu_ms: Number(input.profile.max_cpu_ms ?? 120000),
    max_memory_mb: Number(input.profile.max_memory_mb ?? 2048),
    network_egress_allowed: input.profile.network_egress_allowed === true,
    approval_required: input.profile.approval_required === true,
    priority: Number(input.profile.priority ?? 100),
    version: 1,
    active: input.profile.active !== false,
    metadata: {},
  });
  await auditSecurity({ actorUserId: input.auth.userId, action: "admin.security.terminal_profile_created", targetType: "terminal_execution_profile", targetId: String(row.id), reason, metadata: { key } });
  return row;
}

export async function duplicateTerminalProfile(input: { auth: AuthContext; id: string; newKey: string; reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("agent.terminal_policy.manage");
  const reason = requireReason(input.reason, "duplicate a terminal policy profile");
  const key = input.newKey.trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,60}$/.test(key)) throw new AppError("VALIDATION_ERROR", "Profile key must be 2-60 lowercase letters, numbers, underscores or hyphens.", 400);
  const store = getStore();
  const profile = await store.getOne<Record<string, unknown>>("terminal_execution_profiles", { id: input.id });
  if (!profile) throw new AppError("NOT_FOUND", "Terminal profile not found.", 404);
  if (await store.getOne<Record<string, unknown>>("terminal_execution_profiles", { key })) throw new AppError("CONFLICT", "A terminal profile with this key already exists.", 409);
  const row = await store.insertRow("terminal_execution_profiles", {
    key,
    name: `${String(profile.name)} (copy)`,
    description: profile.description ?? "",
    allowed_executables: profile.allowed_executables ?? [],
    allowed_operations: profile.allowed_operations ?? [],
    arg_constraints: profile.arg_constraints ?? {},
    cwd_constraint: profile.cwd_constraint ?? "/workspace",
    max_timeout_ms: profile.max_timeout_ms ?? 300000,
    max_cpu_ms: profile.max_cpu_ms ?? 120000,
    max_memory_mb: profile.max_memory_mb ?? 2048,
    network_egress_allowed: profile.network_egress_allowed === true,
    approval_required: profile.approval_required === true,
    priority: profile.priority ?? 100,
    version: 1,
    active: profile.active !== false,
    metadata: { ...((profile.metadata as Record<string, unknown> | undefined) ?? {}), duplicatedFrom: profile.key },
  });
  await store.insertRow("configuration_change_events", { key: `terminal_profile:${key}`, before: null, after: row, actor_user_id: input.auth.userId });
  await auditSecurity({ actorUserId: input.auth.userId, action: "admin.security.terminal_profile_duplicated", targetType: "terminal_execution_profile", targetId: String(row.id), reason, metadata: { sourceProfile: profile.key, key } });
  return row;
}

export async function rollbackTerminalProfile(input: { auth: AuthContext; id: string; reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("agent.terminal_policy.manage");
  const reason = requireReason(input.reason, "roll back a terminal policy profile");
  const store = getStore();
  const profile = await store.getOne<Record<string, unknown>>("terminal_execution_profiles", { id: input.id });
  if (!profile) throw new AppError("NOT_FOUND", "Terminal profile not found.", 404);
  const events = await store.list<Record<string, unknown>>("configuration_change_events", { key: `terminal_profile:${String(profile.key)}` }, { orderBy: "created_at", ascending: false, limit: 20 });
  const previous = events.find((event) => event.before && typeof event.before === "object")?.before as Record<string, unknown> | undefined;
  if (!previous) throw new AppError("CONFLICT", "No previous version is available to roll back to.", 409);
  const restored = await updateTerminalProfile({ auth: input.auth, id: input.id, patch: previous, reason });
  return restored;
}

// ---------------------------------------------------------------- Break-glass source inspection
export async function requestBreakGlass(input: { auth: AuthContext; orgId: string; permission: SecurityPermission; targetType: string; targetId: string; justification: string; mfaVerified: boolean; reason?: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission(input.permission);
  const justification = requireReason(input.justification, "request break-glass access", 10);
  if (input.mfaVerified !== true) throw new AppError("FORBIDDEN", "Strong authentication (MFA) must be verified before requesting break-glass access.", 403, { code: "MFA_REQUIRED" });
  const store = getStore();
  if (!ALL_SECURITY_PERMISSIONS.includes(input.permission)) throw new AppError("VALIDATION_ERROR", "Unknown security permission.", 400);
  await store.requireOrg(input.orgId);
  // Break-glass is always dual-approved; no plan gets silent auto-approval.
  const requiresDual = true;
  const row = await store.insertRow("security_break_glass_requests", {
    org_id: input.orgId,
    admin_user_id: input.auth.userId,
    permission: input.permission,
    target_type: input.targetType,
    target_id: input.targetId,
    justification,
    mfa_verified: input.mfaVerified === true,
    status: "pending",
    second_approver_id: null,
    approved_at: null,
    expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    used_at: null,
    metadata: { dualApprovalRequired: true },
  });
  await auditSecurity({ actorUserId: input.auth.userId, orgId: input.orgId, action: "admin.security.break_glass_requested", targetType: input.targetType, targetId: input.targetId, reason: justification, metadata: { permission: input.permission, requestId: row.id, requiresDual, mfaVerified: input.mfaVerified } });
  return row;
}

export async function approveBreakGlass(input: { auth: AuthContext; requestId: string; reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.policy.manage");
  const reason = requireReason(input.reason, "approve a break-glass request");
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("security_break_glass_requests", { id: input.requestId });
  if (!row) throw new AppError("NOT_FOUND", "Break-glass request not found.", 404);
  if (String(row.admin_user_id) === input.auth.userId) throw new AppError("FORBIDDEN", "A second administrator must approve break-glass access.", 403);
  if (row.status !== "pending") throw new AppError("CONFLICT", "Break-glass request is not pending.", 409);
  const updatedRows = await store.updateRows("security_break_glass_requests", { id: input.requestId, status: "pending" }, { status: "approved", second_approver_id: input.auth.userId, approved_at: nowIso(), expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString() });
  if (updatedRows.length === 0) throw new AppError("CONFLICT", "Break-glass request is no longer pending.", 409);
  const updated = updatedRows[0] ?? row;
  await auditSecurity({ actorUserId: input.auth.userId, orgId: String(row.org_id), action: "admin.security.break_glass_approved", targetType: row.target_type ? String(row.target_type) : "break_glass", targetId: row.target_id ? String(row.target_id) : input.requestId, reason, metadata: { requestId: input.requestId } });
  return updated;
}

/**
 * Permission-controlled, time-limited, audited admin source inspection (break-glass).
 * Ordinary users have no route or permission that returns project source.
 */
export async function inspectProjectSource(input: { auth: AuthContext; orgId: string; projectId: string; requestId: string; reason: string }): Promise<{ projectId: string; files: Array<{ path: string; content: string }>; requestId: string }> {
  await requireSecurityPermission("project.source.inspect");
  const reason = requireReason(input.reason, "inspect project source", 4);
  const store = getStore();
  const request = await store.getOne<Record<string, unknown>>("security_break_glass_requests", { id: input.requestId, org_id: input.orgId });
  if (!request) throw new AppError("NOT_FOUND", "Break-glass request not found.", 404);
  if (String(request.admin_user_id) !== input.auth.userId) throw new AppError("FORBIDDEN", "Break-glass request belongs to another administrator.", 403);
  if (request.permission !== "project.source.inspect") throw new AppError("FORBIDDEN", "Break-glass request is for a different permission.", 403);
  if (request.status !== "approved" || !request.mfa_verified) throw new AppError("FORBIDDEN", "Break-glass access is not approved or strong authentication was not verified.", 403);
  if (Date.parse(String(request.expires_at ?? 0)) <= Date.now()) throw new AppError("FORBIDDEN", "Break-glass access has expired.", 403);
  if (request.target_id && String(request.target_id) !== input.projectId) throw new AppError("FORBIDDEN", "Break-glass request targets a different resource.", 403);
  const project = await store.getProjectForOrg(input.projectId, input.orgId);
  if (!project) throw new AppError("NOT_FOUND", "Project not found.", 404);
  const files = await store.getProjectFiles(input.projectId);
  await store.updateRows("security_break_glass_requests", { id: input.requestId }, { used_at: nowIso() });
  await auditSecurity({ actorUserId: input.auth.userId, orgId: input.orgId, action: "admin.security.source_inspected", targetType: "project", targetId: input.projectId, reason, metadata: { requestId: input.requestId, fileCount: files.length } });
  return { projectId: input.projectId, requestId: input.requestId, files: files.map((file) => ({ path: file.path, content: file.content })) };
}

export async function getIncidentCounts(orgId?: string | null): Promise<Record<string, number>> {
  const store = getStore();
  const incidents = await store.list<Record<string, unknown>>("security_incidents", orgId ? { org_id: orgId } : {}, { limit: 1000 });
  const counts: Record<string, number> = {};
  for (const incident of incidents) {
    const status = String(incident.status ?? "open");
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return counts;
}

export function hasSecurityPermissionForAuth(auth: AuthContext, permission: SecurityPermission): boolean {
  return hasSecurityPermission(auth, permission);
}
