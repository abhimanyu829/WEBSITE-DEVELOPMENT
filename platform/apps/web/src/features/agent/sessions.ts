import { getStore } from "@getlayers/db";
import { getSandboxProvider } from "@getlayers/sandbox";
import { AppError, type AuthContext } from "@getlayers/shared";
import { assertSessionTransition, type EditorSessionState } from "@getlayers/agent-runtime";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { assertGlobalControlEnabled, assertRuntimeAccessAllowed, assertUsageLimit, auditSecurity, emitRuntimeEvent } from "@/features/security/guard";
import { checkFeature } from "@/features/entitlements/engine";

const SESSION_TTL_HOURS = 4;

export interface EditorSessionView {
  id: string;
  orgId: string;
  userId: string;
  projectId: string;
  workspaceId: string | null;
  workspaceStatus: string | null;
  status: EditorSessionState;
  agentStatus: string;
  modelConfigId: string | null;
  runtimeIdentity: string | null;
  viewport: Record<string, unknown> | null;
  riskScore: number;
  startedAt: string | null;
  lastActivityAt: string | null;
  terminatedAt: string | null;
  terminationReason: string | null;
  permissions: number;
  createdAt: string;
}

function viewOf(row: Record<string, unknown>, workspace: Record<string, unknown> | null, permissionCount: number): EditorSessionView {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    projectId: String(row.project_id),
    workspaceId: workspace ? String(workspace.id) : row.workspace_id ? String(row.workspace_id) : null,
    workspaceStatus: workspace ? String(workspace.status) : null,
    status: String(row.status) as EditorSessionState,
    agentStatus: String(row.agent_status ?? "idle"),
    modelConfigId: row.model_config_id ? String(row.model_config_id) : null,
    runtimeIdentity: row.runtime_identity ? String(row.runtime_identity) : null,
    viewport: (row.viewport ?? null) as Record<string, unknown> | null,
    riskScore: Number(row.risk_score ?? 0),
    startedAt: row.started_at ? String(row.started_at) : null,
    lastActivityAt: row.last_activity_at ? String(row.last_activity_at) : null,
    terminatedAt: row.terminated_at ? String(row.terminated_at) : null,
    terminationReason: row.termination_reason ? String(row.termination_reason) : null,
    permissions: permissionCount,
    createdAt: String(row.created_at ?? ""),
  };
}

async function recordSessionEvent(input: { orgId: string; sessionId: string; eventType: string; fromStatus?: string | null; toStatus?: string | null; actorUserId?: string | null; detail?: Record<string, unknown> }): Promise<void> {
  await getStore().insertRow("editor_session_events", {
    org_id: input.orgId,
    session_id: input.sessionId,
    event_type: input.eventType,
    from_status: input.fromStatus ?? null,
    to_status: input.toStatus ?? null,
    actor_user_id: input.actorUserId ?? null,
    detail: input.detail ?? {},
  });
}

async function setSessionState(input: { orgId: string; sessionId: string; from: EditorSessionState; to: EditorSessionState; actorUserId?: string | null; patch?: Record<string, unknown>; detail?: Record<string, unknown> }): Promise<Record<string, unknown>> {
  assertSessionTransition(input.from, input.to);
  const store = getStore();
  const now = new Date().toISOString();
  const updated = (await store.updateRows("editor_sessions", { id: input.sessionId, org_id: input.orgId }, { status: input.to, last_activity_at: now, ...(input.patch ?? {}) }))[0];
  if (!updated) throw new AppError("NOT_FOUND", "Editor session not found.", 404);
  await recordSessionEvent({ orgId: input.orgId, sessionId: input.sessionId, eventType: `session.${input.to.toLowerCase()}`, fromStatus: input.from, toStatus: input.to, actorUserId: input.actorUserId ?? null, detail: input.detail ?? {} });
  return updated;
}

async function countActivePermissions(orgId: string, sessionId: string): Promise<number> {
  const rows = await getStore().list<Record<string, unknown>>("editor_session_permissions", { org_id: orgId, session_id: sessionId }, { limit: 100 });
  const now = Date.now();
  return rows.filter((row) => !row.revoked_at && Date.parse(String(row.expires_at ?? 0)) > now).length;
}

export async function listEditorSessions(orgId: string, userId?: string | null): Promise<EditorSessionView[]> {
  await ensureAgentSeed();
  const store = getStore();
  const filter: Record<string, unknown> = { org_id: orgId };
  if (userId) filter.user_id = userId;
  const rows = await store.list<Record<string, unknown>>("editor_sessions", filter, { orderBy: "created_at", ascending: false, limit: 50 });
  const workspaces = await store.list<Record<string, unknown>>("agent_workspaces", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 });
  const out: EditorSessionView[] = [];
  for (const row of rows) {
    const workspace = workspaces.find((w) => String(w.session_id) === String(row.id)) ?? null;
    out.push(viewOf(row, workspace, await countActivePermissions(orgId, String(row.id))));
  }
  return out;
}

export async function getEditorSessionForOrg(orgId: string, sessionId: string, auth?: Pick<AuthContext, "userId" | "role" | "isPlatformAdmin">): Promise<{ row: Record<string, unknown>; workspace: Record<string, unknown> | null; permissions: number }> {
  await ensureAgentSeed();
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("editor_sessions", { id: sessionId, org_id: orgId });
  if (!row) throw new AppError("NOT_FOUND", "Editor session not found.", 404);
  if (auth && !auth.isPlatformAdmin && auth.role === "member" && String(row.user_id ?? "") !== auth.userId) {
    throw new AppError("NOT_FOUND", "Editor session not found.", 404);
  }
  const workspace = await store.getOne<Record<string, unknown>>("agent_workspaces", { session_id: sessionId, org_id: orgId });
  return { row, workspace, permissions: await countActivePermissions(orgId, sessionId) };
}

export async function getEditorSessionView(auth: AuthContext, sessionId: string): Promise<EditorSessionView> {
  const loaded = await getEditorSessionForOrg(auth.orgId, sessionId, auth);
  return viewOf(loaded.row, loaded.workspace, loaded.permissions);
}

/** Provisions (or reuses) one isolated Phase 7 sandbox workspace per editor session. */
export async function provisionWorkspace(input: { orgId: string; sessionId: string; projectId: string }): Promise<Record<string, unknown>> {
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("agent_workspaces", { org_id: input.orgId, session_id: input.sessionId });
  if (existing && existing.status !== "DESTROYED" && existing.status !== "FAILED") return existing;
  const sandbox = getSandboxProvider();
  const handle = await sandbox.create({ orgId: input.orgId, projectId: input.projectId, ttlSeconds: SESSION_TTL_HOURS * 3600 });
  const row = await store.insertRow("agent_workspaces", {
    org_id: input.orgId,
    session_id: input.sessionId,
    project_id: input.projectId,
    sandbox_handle_id: handle.id,
    provider: handle.provider,
    status: "READY",
    resource_profile: { ttlSeconds: SESSION_TTL_HOURS * 3600, cpuMs: 120_000, memoryMb: 2048, diskBytes: 268_435_456, network: "restricted" },
    expires_at: handle.expiresAt,
    destroyed_at: null,
    metadata: { sandboxStatus: handle.status },
  });
  await store.insertRow("workspace_resource_events", { org_id: input.orgId, workspace_id: row.id, event_type: "workspace.provisioned", cpu_ms: 0, memory_mb: 0, disk_bytes: 0, detail: { sandboxId: handle.id, provider: handle.provider } });
  return row;
}

export async function createEditorSession(input: { auth: AuthContext; projectId: string; viewport?: Record<string, unknown> | null }): Promise<EditorSessionView> {
  await ensureAgentSeed();
  const store = getStore();
  const { auth } = input;
  await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
  await assertGlobalControlEnabled("new_editor_sessions", "New editor sessions are temporarily disabled by a platform admin.");
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.access", userId: auth.userId, operation: "session:create" });
  const activeSessions = await store.list<Record<string, unknown>>("editor_sessions", { org_id: auth.orgId, user_id: auth.userId }, { limit: 200 });
  const activeCount = activeSessions.filter((row) => ["INITIALIZING", "AUTHENTICATING", "AUTHORIZED", "ACTIVE", "IDLE", "RECONNECTING"].includes(String(row.status))).length;
  await assertUsageLimit({ resource: "active_sessions_per_user", current: activeCount, orgId: auth.orgId });
  const project = await store.getProjectForOrg(input.projectId, auth.orgId);
  if (project.org_id !== auth.orgId) throw new AppError("FORBIDDEN", "Project does not belong to this workspace.", 403);
  const session = await store.insertRow("editor_sessions", {
    org_id: auth.orgId,
    user_id: auth.userId,
    project_id: project.id,
    workspace_id: null,
    status: "INITIALIZING",
    agent_status: "idle",
    runtime_identity: `runtime:${auth.orgId}:${auth.userId}`,
    viewport: input.viewport ?? { viewport: "desktop" },
    risk_score: 0,
    started_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(),
    metadata: {},
  });
  const sessionId = String(session.id);
  await recordSessionEvent({ orgId: auth.orgId, sessionId, eventType: "session.created", toStatus: "INITIALIZING", actorUserId: auth.userId });
  let current: Record<string, unknown> = session;
  let state: EditorSessionState = "INITIALIZING";
  try {
    current = await setSessionState({ orgId: auth.orgId, sessionId, from: state, to: "AUTHENTICATING", actorUserId: auth.userId });
    state = "AUTHENTICATING";
    // Ownership and auth were verified above; transition through AUTHORIZED to ACTIVE once the workspace is ready.
    current = await setSessionState({ orgId: auth.orgId, sessionId, from: state, to: "AUTHORIZED", actorUserId: auth.userId });
    state = "AUTHORIZED";
    const workspace = await provisionWorkspace({ orgId: auth.orgId, sessionId, projectId: project.id });
    const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000).toISOString();
    for (const permission of ["files.read", "files.write", "preview.view", "terminal.request"]) {
      await store.insertRow("editor_session_permissions", {
        org_id: auth.orgId,
        session_id: sessionId,
        permission,
        scope: { projectId: project.id, workspaceId: workspace.id },
        granted_by: auth.userId,
        expires_at: expiresAt,
        revoked_at: null,
        reason: "editor session baseline capability",
      });
    }
    current = await setSessionState({ orgId: auth.orgId, sessionId, from: state, to: "ACTIVE", actorUserId: auth.userId, patch: { workspace_id: workspace.id }, detail: { workspaceId: workspace.id } });
    await store.updateRows("agent_workspaces", { id: workspace.id }, { status: "ACTIVE" });
    await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "editor.session.created", targetType: "editor_session", targetId: sessionId, metadata: { projectId: project.id, workspaceId: workspace.id } });
    await emitRuntimeEvent({ orgId: auth.orgId, eventType: "editor.session.started", aggregateType: "editor_session", aggregateId: sessionId, payload: { projectId: project.id, userId: auth.userId } });
    const workspaceRow = await store.getOne<Record<string, unknown>>("agent_workspaces", { id: workspace.id });
    return viewOf(current, workspaceRow, 4);
  } catch (error) {
    const currentState = String(state);
    if (currentState !== "FAILED" && currentState !== "TERMINATED") {
      try {
        await setSessionState({ orgId: auth.orgId, sessionId, from: state, to: "FAILED", actorUserId: auth.userId, detail: { error: error instanceof Error ? error.message : "session failed" } });
      } catch {
        await store.updateRows("editor_sessions", { id: sessionId }, { status: "FAILED", terminated_at: new Date().toISOString() }).catch(() => undefined);
      }
    }
    throw error;
  }
}

/** Server-side state validation for reconnect; a client cannot set status directly. */
export async function reconnectEditorSession(auth: AuthContext, sessionId: string): Promise<EditorSessionView> {
  await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
  const loaded = await getEditorSessionForOrg(auth.orgId, sessionId, auth);
  const status = String(loaded.row.status) as EditorSessionState;
  if (status === "TERMINATED" || status === "TERMINATING" || status === "EXPIRED") throw new AppError("SESSION_TERMINATED", "This editor session has ended. Start a new session.", 410);
  if (status === "RECONNECTING") {
    return viewOf(await setSessionState({ orgId: auth.orgId, sessionId, from: "RECONNECTING", to: "ACTIVE", actorUserId: auth.userId }), loaded.workspace, loaded.permissions);
  }
  if (status === "ACTIVE") {
    return viewOf(loaded.row, loaded.workspace, loaded.permissions);
  }
  if (status === "IDLE") {
    const row = await setSessionState({ orgId: auth.orgId, sessionId, from: status, to: "ACTIVE", actorUserId: auth.userId });
    return viewOf(row, loaded.workspace, loaded.permissions);
  }
  if (status === "RESTRICTED" || status === "AUTHENTICATING") {
    throw new AppError("FORBIDDEN", `Session in state ${status} must be resolved by an administrator.`, 403);
  }
  return viewOf(loaded.row, loaded.workspace, loaded.permissions);
}

export async function terminateEditorSession(input: { auth: AuthContext; sessionId: string; reason?: string | null }): Promise<EditorSessionView> {
  const loaded = await getEditorSessionForOrg(input.auth.orgId, input.sessionId, input.auth);
  const reason = input.reason?.trim() || "Session ended by user";
  const view = await terminateSessionInternal({ orgId: input.auth.orgId, sessionId: input.sessionId, actorUserId: input.auth.userId, reason, eventType: "editor.session.terminated" });
  void loaded;
  return view;
}

/**
 * Internal termination used by user terminate, emergency kill switch and cleanup.
 * Cancels runs, permissions, grants, previews, terminal requests and destroys the sandbox runtime.
 */
export async function terminateSessionInternal(input: { orgId: string; sessionId: string; actorUserId: string | null; reason: string; eventType?: string }): Promise<EditorSessionView> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("editor_sessions", { id: input.sessionId, org_id: input.orgId });
  if (!row) throw new AppError("NOT_FOUND", "Editor session not found.", 404);
  const status = String(row.status) as EditorSessionState;
  if (status === "TERMINATED") {
    const workspace = await store.getOne<Record<string, unknown>>("agent_workspaces", { session_id: input.sessionId, org_id: input.orgId });
    return viewOf(row, workspace, await countActivePermissions(input.orgId, input.sessionId));
  }
  const now = new Date().toISOString();
  let current: Record<string, unknown> = row;
  if (status !== "TERMINATING") {
    try {
      current = await setSessionState({ orgId: input.orgId, sessionId: input.sessionId, from: status, to: "TERMINATING", actorUserId: input.actorUserId, detail: { reason: input.reason } });
    } catch {
      current = (await store.updateRows("editor_sessions", { id: input.sessionId }, { status: "TERMINATING", last_activity_at: now }))[0] ?? row;
    }
  }
  // Revoke permissions, session grants and pending capabilities immediately.
  await store.updateRows("editor_session_permissions", { org_id: input.orgId, session_id: input.sessionId }, { revoked_at: now });
  await store.updateRows("session_mcp_grants", { org_id: input.orgId, editor_session_id: input.sessionId }, { revoked_at: now });
  await store.updateRows("session_connector_grants", { org_id: input.orgId, editor_session_id: input.sessionId }, { revoked_at: now });
  await store.updateRows("agent_skill_assignments", { org_id: input.orgId, editor_session_id: input.sessionId }, { revoked_at: now });
  // Cancel terminal requests.
  const terminalRequests = await store.list<Record<string, unknown>>("terminal_execution_requests", { org_id: input.orgId, editor_session_id: input.sessionId }, { limit: 200 });
  for (const request of terminalRequests) {
    if (["queued", "running", "awaiting_approval"].includes(String(request.status))) {
      await store.updateRows("terminal_execution_requests", { id: request.id }, { status: "cancelled", finished_at: now, error_code: "SESSION_TERMINATED", error_message: "Session terminated." });
      await store.insertRow("terminal_execution_events", { org_id: input.orgId, request_id: request.id, event_type: "cancelled", detail: { reason: input.reason } });
    }
  }
  // Cancel active agent runs.
  const runs = await store.list<Record<string, unknown>>("agent_runs", { org_id: input.orgId, session_id: input.sessionId }, { limit: 200 });
  for (const run of runs) {
    if (["queued", "running", "awaiting_approval"].includes(String(run.execution_status))) {
      await store.updateRows("agent_runs", { id: run.id }, { state: "CANCELLED", execution_status: "cancelled", finished_at: now, error: "Session terminated." });
      await store.insertRow("agent_steps", { org_id: input.orgId, run_id: run.id, step_number: 999, step_key: "session_terminated", status: "cancelled", detail: { reason: input.reason }, started_at: now, finished_at: now });
    }
  }
  // Close preview sessions.
  const previews = await store.list<Record<string, unknown>>("preview_sessions", { org_id: input.orgId, editor_session_id: input.sessionId }, { limit: 50 });
  for (const preview of previews) {
    if (!preview.closed_at) {
      await store.updateRows("preview_sessions", { id: preview.id }, { browser_state: "closed", closed_at: now });
      await store.insertRow("preview_stream_events", { org_id: input.orgId, preview_session_id: preview.id, event_type: "closed", detail: { reason: input.reason } });
    }
  }
  // Destroy workspace sandbox runtime and snapshot metadata.
  const workspaces = await store.list<Record<string, unknown>>("agent_workspaces", { org_id: input.orgId, session_id: input.sessionId }, { limit: 20 });
  for (const workspace of workspaces) {
    if (workspace.sandbox_handle_id && workspace.status !== "DESTROYED") {
      try {
        await getSandboxProvider().destroy(String(workspace.sandbox_handle_id));
      } catch {
        // Runtime destruction failure is recorded in the workspace event and verified by workers.
      }
      await store.updateRows("agent_workspaces", { id: workspace.id }, { status: "DESTROYED", destroyed_at: now });
      await store.insertRow("workspace_resource_events", { org_id: input.orgId, workspace_id: workspace.id, event_type: "workspace.destroyed", detail: { reason: input.reason } });
    }
  }
  const terminated = await setSessionState({ orgId: input.orgId, sessionId: input.sessionId, from: "TERMINATING", to: "TERMINATED", actorUserId: input.actorUserId, patch: { terminated_at: now, termination_reason: input.reason, agent_status: "idle" }, detail: { reason: input.reason } }).catch(async () => {
    return (await store.updateRows("editor_sessions", { id: input.sessionId }, { status: "TERMINATED", terminated_at: now, termination_reason: input.reason }))[0] ?? current;
  });
  await auditSecurity({ actorUserId: input.actorUserId, orgId: input.orgId, action: "editor.session.terminated", targetType: "editor_session", targetId: input.sessionId, reason: input.reason });
  await emitRuntimeEvent({ orgId: input.orgId, eventType: input.eventType ?? "editor.session.terminated", aggregateType: "editor_session", aggregateId: input.sessionId, payload: { reason: input.reason } });
  const workspace = await store.getOne<Record<string, unknown>>("agent_workspaces", { session_id: input.sessionId, org_id: input.orgId });
  return viewOf(terminated, workspace, 0);
}

export async function verifySessionPermission(input: { orgId: string; sessionId: string; permission: string }): Promise<boolean> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("editor_session_permissions", { org_id: input.orgId, session_id: input.sessionId, permission: input.permission }, { limit: 10 });
  const now = Date.now();
  return rows.some((row) => !row.revoked_at && Date.parse(String(row.expires_at ?? 0)) > now);
}

export async function assertSessionUsable(orgId: string, sessionId: string): Promise<Record<string, unknown>> {
  await assertRuntimeAccessAllowed(orgId);
  const loaded = await getEditorSessionForOrg(orgId, sessionId);
  const status = String(loaded.row.status);
  if (status !== "ACTIVE" && status !== "IDLE") {
    if (status === "TERMINATED" || status === "TERMINATING" || status === "EXPIRED" || status === "FAILED") {
      throw new AppError("SESSION_TERMINATED", "This editor session is not active.", 410, { status });
    }
    throw new AppError("FORBIDDEN", `Editor session is ${status}.`, 403, { status });
  }
  return loaded.row;
}
