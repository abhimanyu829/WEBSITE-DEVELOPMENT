import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { AGENT_KEYS, getAgentDefinition, listAgentDefinitions, listAgentVersions, updateAgentDefinition } from "@getlayers/agent-registry";
import {
  getGraphCheckpointForOrg,
  getGraphRunForOrg,
  getPlanMatrixRow,
  listGraphCheckpointsForThread,
  listGraphInterruptsForThread,
  listGraphRuns,
  listPolicyDecisions,
  resumeGraphRun,
  startGraphRun,
  decideGraphInterrupt,
  terminateGraphRunsForScope,
  verifyGraphTermination,
  issueTaskToken,
  verifyTaskToken,
  rotateTaskTokenSigningKey,
  revokeTaskTokensForScope,
  isGraphRuntimeEnabled,
  normalizePlanMatrixKey,
  sanitizeGraphCheckpointForClient,
  sanitizeGraphInterruptForClient,
  sanitizeGraphRunForClient,
  derivePlanFromPrompt,
  type GraphToolExecutor,
} from "@getlayers/agent-graph";
import { checkFeature } from "@/features/entitlements/engine";
import { auditSecurity, emitRuntimeEvent, requireReason, requireSecurityPermission } from "@/features/security/guard";
import { hasSecurityPermission, type SecurityPermission } from "@/lib/security-permissions";
import { ensurePhase36Seeds } from "./bootstrap";

export async function resolveSessionScope(auth: AuthContext, sessionId: string): Promise<Record<string, unknown>> {
  const session = await getStore().getOne<Record<string, unknown>>("editor_sessions", { id: sessionId, org_id: auth.orgId });
  if (!session) throw new AppError("NOT_FOUND", "Editor session not found.", 404);
  if (String(session.user_id) !== auth.userId && !auth.isPlatformAdmin) throw new AppError("FORBIDDEN", "You can only use your own editor session.", 403);
  return session;
}

async function allToolNames(): Promise<string[]> {
  const definitions = await listAgentDefinitions();
  return Array.from(new Set(definitions.flatMap((definition) => definition.allowedTools)));
}

async function supervisorTokenFor(input: { orgId: string; userId: string | null; sessionId: string; taskId: string; planKey?: string; allowedTools?: string[]; ttlMs?: number; metadata?: Record<string, unknown> }): Promise<{ token: string; tokenId: string; expiresAt: string; planKey: string }> {
  await ensurePhase36Seeds();
  const matrix = await getPlanMatrixRow((await getStore().requireOrg(input.orgId)).plan ?? "free");
  const supervisor = await getAgentDefinition("supervisor");
  // Only explicit supervisor tools (or the caller's server-derived plan tools) are granted.
  const tools = Array.from(new Set([...(supervisor?.allowedTools ?? []), ...(input.allowedTools ?? [])]));
  const issued = await issueTaskToken({
    orgId: input.orgId,
    taskId: input.taskId,
    sessionId: input.sessionId,
    userId: input.userId,
    agentKey: "supervisor",
    allowedTools: tools,
    planKey: matrix.plan_key,
    riskCeiling: 60,
    ...(input.ttlMs ? { ttlMs: input.ttlMs } : {}),
    metadata: input.metadata ?? {},
  });
  return { token: issued.token, tokenId: issued.tokenId, expiresAt: issued.expiresAt, planKey: matrix.plan_key };
}

export async function issueStudioSupervisorToken(auth: AuthContext, input: { sessionId: string; taskId: string; ttlMs?: number }): Promise<{ token: string; tokenId: string; expiresAt: string; planKey: string }> {
  await ensurePhase36Seeds();
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.agent.supervisor", userId: auth.userId, operation: "graph:token" });
  await resolveSessionScope(auth, input.sessionId);
  if (!(await isGraphRuntimeEnabled())) throw new AppError("GRAPH_DISABLED", "Multi-agent graph runtime is disabled. The Phase 25 pipeline remains the default.", 503);
  const matrix = await getPlanMatrixRow(String((await getStore().requireOrg(auth.orgId)).plan ?? "free"));
  const issued = await supervisorTokenFor({ orgId: auth.orgId, userId: auth.userId, sessionId: input.sessionId, taskId: input.taskId, planKey: matrix.plan_key, ...(input.ttlMs ? { ttlMs: input.ttlMs } : {}) });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.graph.task_token_issued", targetType: "editor_session", targetId: input.sessionId, metadata: { taskId: input.taskId, tokenId: issued.tokenId, planKey: issued.planKey } });
  return issued;
}

export interface StartGraphInput {
  sessionId: string;
  taskId?: string;
  prompt: string;
  projectId?: string | null;
  parallel?: boolean;
  agentKey?: string;
  executeTool?: GraphToolExecutor;
  fetchImpl?: typeof fetch;
}

/** Starts a graph run through the backend policy engine; returns only sanitized output and opaque handles. */
export async function startStudioGraphRun(auth: AuthContext, input: StartGraphInput): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  const prompt = input.prompt.trim();
  if (prompt.length < 2) throw new AppError("VALIDATION_ERROR", "Describe what you want the agents to do.", 400);
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.agent.supervisor", userId: auth.userId, operation: "graph:start" });
  if (!(await isGraphRuntimeEnabled())) throw new AppError("GRAPH_DISABLED", "Multi-agent graph runtime is disabled. The Phase 25 pipeline remains the default.", 503);
  const session = await resolveSessionScope(auth, input.sessionId);
  const matrix = await getPlanMatrixRow(String((await getStore().requireOrg(auth.orgId)).plan ?? "free"));
  if (!matrix.agent_access.includes("supervisor")) throw new AppError("FEATURE_RESTRICTED", "Supervisor agent is not available on the current plan.", 403, { code: "FEATURE_RESTRICTED", feature: "studio.agent.supervisor", currentPlan: matrix.plan_key });
  const taskId = input.taskId ?? `task_${crypto.randomUUID()}`;
  const sessionProjectId = session.project_id ? String(session.project_id) : null;
  if (input.projectId && input.projectId !== sessionProjectId) {
    throw new AppError("FORBIDDEN", "Project does not belong to this editor session.", 403);
  }
  const projectId = sessionProjectId;
  if (projectId) {
    const ownedProject = await getStore().getProjectForOrg(projectId, auth.orgId);
    if (!ownedProject) throw new AppError("FORBIDDEN", "Project does not belong to this workspace.", 403);
  }
  const plan = derivePlanFromPrompt({ prompt, projectId });
  for (const step of plan) {
    const agent = await getAgentDefinition(step.agentKey);
    if (!agent) throw new AppError("AGENT_NOT_CONFIGURED", `Agent "${step.agentKey}" is not registered.`, 404);
    await checkFeature({ orgId: auth.orgId, featureKey: `studio.agent.${step.agentKey}`, userId: auth.userId, operation: `graph:agent:${step.agentKey}` });
  }
  const issued = await supervisorTokenFor({ orgId: auth.orgId, userId: auth.userId, sessionId: input.sessionId, taskId, planKey: matrix.plan_key, allowedTools: ["route_subtask", "delegate_subtask", "collect_results", "finalize_response", ...plan.flatMap((step) => [step.toolCall.tool])], ...(auth.isPlatformAdmin ? { metadata: { adminInitiated: true } } : {}) });
  try {
    const outcome = await startGraphRun({
      orgId: auth.orgId,
      userId: auth.userId,
      editorSessionId: input.sessionId,
      projectId,
      taskId,
      token: issued.token,
      prompt,
      plan,
      ...(input.agentKey ? { agentKey: input.agentKey } : {}),
      ...(input.parallel ? { parallel: true } : {}),
      ...(input.executeTool ? { executeTool: input.executeTool } : {}),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
    await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.graph.run_started", targetType: "graph_run", targetId: String((outcome.run as Record<string, unknown>).id ?? ""), metadata: { taskId, threadId: (outcome.run as Record<string, unknown>).thread_id ?? null, state: outcome.run.state, tokenId: issued.tokenId, plan: plan.map((step) => step.agentKey) } });
    await emitRuntimeEvent({ orgId: auth.orgId, eventType: "studio.graph.run.started", aggregateType: "graph_run", aggregateId: String((outcome.run as Record<string, unknown>).id ?? ""), payload: { taskId, state: outcome.run.state } });
    return { ...outcome, taskId, tokenId: issued.tokenId }; // signed task token stays server-side only
  } catch (error) {
    // On terminal policy denial the supervisor token is revoked and runtime torn down.
    await revokeTaskTokensForScope({ orgId: auth.orgId, taskId, reason: "graph start failed" });
    throw error;
  }
}

async function freshSupervisorTokenForRun(auth: AuthContext, run: Record<string, unknown>): Promise<string> {
  const plan = Array.isArray((run.input as Record<string, unknown> | undefined)?.plan) ? ((run.input as Record<string, unknown>).plan as Array<{ toolCall?: { tool?: string } }>) : [];
  const issued = await supervisorTokenFor({
    orgId: auth.orgId,
    userId: run.user_id ? String(run.user_id) : auth.userId,
    sessionId: String(run.editor_session_id),
    taskId: String(run.task_id),
    planKey: String(run.plan_key ?? "free"),
    allowedTools: ["route_subtask", "delegate_subtask", "collect_results", "finalize_response", ...plan.map((step) => step.toolCall?.tool ?? "").filter(Boolean)],
  });
  return issued.token;
}

export async function getStudioGraphRun(auth: AuthContext, input: { threadId?: string | null; runId?: string | null }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  const run = await getGraphRunForOrg({ orgId: auth.orgId, ...(input.threadId ? { threadId: input.threadId } : {}), ...(input.runId ? { runId: input.runId } : {}) });
  if (!run) throw new AppError("NOT_FOUND", "Graph run not found.", 404);
  if (String(run.user_id ?? "") !== auth.userId && !auth.isPlatformAdmin) throw new AppError("NOT_FOUND", "Graph run not found.", 404);
  const threadId = String(run.thread_id);
  const [checkpoints, interrupts, events] = await Promise.all([
    listGraphCheckpointsForThread({ orgId: auth.orgId, threadId }),
    listGraphInterruptsForThread({ orgId: auth.orgId, threadId }),
    getStore().list<Record<string, unknown>>("graph_events", { org_id: auth.orgId, thread_id: threadId }, { orderBy: "created_at", ascending: true, limit: 200 }),
  ]);
  return {
    run: sanitizeGraphRunForClient(run),
    checkpoints: checkpoints.map((cp) => sanitizeGraphCheckpointForClient(cp)).map((cp) => ({ id: cp.id, checkpoint_id: cp.checkpoint_id, sequence: cp.sequence, node: cp.node, next_node: cp.next_node, interrupted: cp.interrupted, terminated: cp.terminated, completedSteps: cp.completed_steps ?? [], createdAt: cp.created_at })),
    interrupts: interrupts.map((row) => sanitizeGraphInterruptForClient(row)),
    events: events.map((event) => {
      const detail = event.detail && typeof event.detail === "object" ? { ...(event.detail as Record<string, unknown>) } : {};
      if ("changedPaths" in detail) {
        detail.changedCount = Array.isArray(detail.changedPaths) ? detail.changedPaths.length : 0;
        delete detail.changedPaths;
      }
      return { id: event.id, event_type: event.event_type, node: event.node, detail, createdAt: event.created_at };
    }),
  };
}

export async function decideAndResumeStudioInterrupt(auth: AuthContext, input: { interruptId: string; decision: "approve" | "edit" | "reject" | "respond"; editedCall?: { args?: Record<string, unknown> }; response?: string; reason?: string | null; executeTool?: GraphToolExecutor; fetchImpl?: typeof fetch }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  const store = getStore();
  const interrupt = await store.getOne<Record<string, unknown>>("graph_interrupts", { id: input.interruptId, org_id: auth.orgId });
  if (!interrupt) throw new AppError("NOT_FOUND", "Graph interrupt not found.", 404);
  const run = await store.getOne<Record<string, unknown>>("graph_runs", { id: interrupt.run_id, org_id: auth.orgId });
  if (!run) throw new AppError("NOT_FOUND", "Graph run not found.", 404);
  if (String(run.user_id ?? "") !== auth.userId && !auth.isPlatformAdmin) throw new AppError("NOT_FOUND", "Graph interrupt not found.", 404);
  if (["approve", "edit", "reject"].includes(input.decision)) {
    await checkFeature({ orgId: auth.orgId, featureKey: "studio.graph.checkpoint_resume", userId: auth.userId, operation: "graph:resume" });
  }
  const decided = await decideGraphInterrupt({
    orgId: auth.orgId,
    threadId: String(interrupt.thread_id),
    interruptId: input.interruptId,
    decision: input.decision,
    actorUserId: auth.userId,
    ...(input.editedCall ? { editedCall: input.editedCall } : {}),
    ...(input.response ? { response: input.response } : {}),
    reason: input.reason ?? null,
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.graph.interrupt_decided", targetType: "graph_interrupt", targetId: input.interruptId, reason: input.reason ?? null, metadata: { decision: input.decision, decisionStatus: decided.status, runId: interrupt.run_id } });
  if (input.decision === "respond") {
    return { interrupt: decided, run: null, resumed: false, reason: "respond records context and keeps approval pending; it never approves or denies." };
  }
  const token = await freshSupervisorTokenForRun(auth, run);
  const resumed = await resumeGraphRun({
    orgId: auth.orgId,
    threadId: String(interrupt.thread_id),
    token,
    actorUserId: auth.userId,
    ...(input.executeTool ? { executeTool: input.executeTool } : {}),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.graph.run_resumed", targetType: "graph_run", targetId: String(run.id), metadata: { decision: input.decision, state: resumed.run.state, threadId: interrupt.thread_id } });
  return { ...resumed, interrupt: decided, resumed: true };
}

export async function resumeStudioGraphRun(auth: AuthContext, input: { threadId: string; executeTool?: GraphToolExecutor; fetchImpl?: typeof fetch }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  const run = await getGraphRunForOrg({ orgId: auth.orgId, threadId: input.threadId });
  if (!run) throw new AppError("NOT_FOUND", "Graph run not found.", 404);
  if (String(run.user_id ?? "") !== auth.userId && !auth.isPlatformAdmin) throw new AppError("NOT_FOUND", "Graph run not found.", 404);
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.graph.checkpoint_resume", userId: auth.userId, operation: "graph:resume" });
  const token = await freshSupervisorTokenForRun(auth, run);
  const resumed = await resumeGraphRun({
    orgId: auth.orgId,
    threadId: input.threadId,
    token,
    actorUserId: auth.userId,
    ...(input.executeTool ? { executeTool: input.executeTool } : {}),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.graph.run_resumed", targetType: "graph_run", targetId: String(run.id), metadata: { state: resumed.run.state, threadId: input.threadId } });
  return { ...resumed };
}

/** Admin-only cross-tenant-safe checkpoint/run lookup. Returns null for other orgs (API replies 404). */
export async function getAdminGraphCheckpoint(auth: AuthContext, checkpointId: string, orgId?: string | null): Promise<Record<string, unknown> | null> {
  await requireSecurityPermission("security.session.inspect");
  await ensurePhase36Seeds();
  const scopedOrg = orgId && auth.isPlatformAdmin ? orgId : auth.orgId;
  const checkpoint = await getGraphCheckpointForOrg({ orgId: scopedOrg, checkpointId });
  if (!checkpoint) return null;
  const run = await getGraphRunForOrg({ orgId: scopedOrg, runId: String(checkpoint.run_id) });
  return {
    checkpoint: sanitizeGraphCheckpointForClient(checkpoint),
    run: run ? sanitizeGraphRunForClient(run) : null,
  };
}

export async function getSecurityGraphOverview(auth: AuthContext, orgFilter?: string | null): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.session.inspect");
  await ensurePhase36Seeds();
  const orgId = orgFilter && auth.isPlatformAdmin ? orgFilter : auth.orgId;
  const [runs, decisions, checkpoints] = await Promise.all([
    listGraphRuns({ orgId, limit: 500 }),
    listPolicyDecisions({ orgId, limit: 500 }),
    getStore().list<Record<string, unknown>>("graph_checkpoints", { org_id: orgId }, { limit: 1000 }),
  ]);
  const activeRuns = runs.filter((run) => ["QUEUED", "RUNNING", "AWAITING_APPROVAL"].includes(String(run.state)) && !run.terminated_at);
  const pendingInterrupts = await getStore().list<Record<string, unknown>>("graph_interrupts", { org_id: orgId, status: "pending" }, { orderBy: "created_at", ascending: true, limit: 200 });
  const denialsByAgent: Record<string, number> = {};
  for (const decision of decisions) {
    if (decision.decision !== "deny") continue;
    const key = String(decision.agent_key ?? "unknown");
    denialsByAgent[key] = (denialsByAgent[key] ?? 0) + 1;
  }
  return {
    orgId,
    graphEnabled: await isGraphRuntimeEnabled(),
    activeThreads: activeRuns.map((run) => ({ id: run.id, threadId: run.thread_id, agentKey: run.agent_key, state: run.state, taskId: run.task_id, projectId: run.project_id, sessionId: run.editor_session_id, riskScore: run.risk_score, updatedAt: run.updated_at })),
    checkpointCount: checkpoints.length,
    interruptQueue: pendingInterrupts.map((row) => sanitizeGraphInterruptForClient(row)),
    policyDenials: decisions.filter((decision) => decision.decision === "deny").slice(0, 100),
    denialsByAgent,
    policyDecisionCount: decisions.length,
    runs: runs.slice(0, 100).map((run) => sanitizeGraphRunForClient(run)),
  };
}

export async function adminTerminateGraphThread(auth: AuthContext, input: { threadId: string; orgId?: string | null; reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.session.terminate");
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "terminate a graph thread");
  const store = getStore();
  const scopedOrg = input.orgId && auth.isPlatformAdmin ? input.orgId : auth.orgId;
  const run = await store.getOne<Record<string, unknown>>("graph_runs", { thread_id: input.threadId, org_id: scopedOrg });
  if (!run) throw new AppError("NOT_FOUND", "Graph thread not found.", 404);
  const terminated = await terminateGraphRunsForScope({ orgId: scopedOrg, editorSessionId: String(run.editor_session_id), reason });
  const verification = await verifyGraphTermination({ orgId: scopedOrg, threadId: input.threadId });
  await auditSecurity({ actorUserId: auth.userId, orgId: scopedOrg, action: "admin.graph.thread_terminated", targetType: "graph_thread", targetId: input.threadId, reason, metadata: { terminated, verification } });
  return { terminated, verification };
}

export async function adminRotateTaskSigningKey(auth: AuthContext, input: { reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.policy.manage");
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "rotate the task-token signing key");
  const rotated = await rotateTaskTokenSigningKey({ actorUserId: auth.userId, reason });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.graph.signing_key_rotated", targetType: "signing_key", targetId: `v${rotated.keyVersion}`, reason, metadata: rotated });
  return rotated;
}

export async function getGraphStatusForStudio(auth: AuthContext, sessionId: string): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  await resolveSessionScope(auth, sessionId);
  const runs = await getStore().list<Record<string, unknown>>("graph_runs", { org_id: auth.orgId, editor_session_id: sessionId }, { orderBy: "created_at", ascending: false, limit: 50 });
  return { runs: runs.map((run) => sanitizeGraphRunForClient(run)), graphEnabled: await isGraphRuntimeEnabled() };
}

export async function listAdminAgents(auth: AuthContext): Promise<Array<Record<string, unknown>>> {
  await requireSecurityPermission("security.policy.manage");
  await ensurePhase36Seeds();
  const definitions = await listAgentDefinitions();
  const result: Array<Record<string, unknown>> = [];
  for (const definition of definitions) {
    result.push({ ...definition, versions: await listAgentVersions(definition.key) });
  }
  return result;
}

export async function updateAdminAgent(auth: AuthContext, input: { agentKey: string; reason: string; name?: string; description?: string; allowedTools?: string[]; active?: boolean; systemPromptKey?: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.policy.manage");
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "update an agent definition");
  const updated = await updateAgentDefinition({
    agentKey: input.agentKey,
    actorUserId: auth.userId,
    reason,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.allowedTools !== undefined ? { allowedTools: input.allowedTools } : {}),
    ...(input.active !== undefined ? { active: input.active } : {}),
    ...(input.systemPromptKey !== undefined ? { systemPromptKey: input.systemPromptKey } : {}),
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.agents.updated", targetType: "agent_definition", targetId: input.agentKey, reason, metadata: { version: (updated.version as Record<string, unknown>).version ?? null } });
  return updated;
}

export function assertPermission(auth: AuthContext, permission: SecurityPermission): void {
  if (!auth.isPlatformAdmin || !hasSecurityPermission(auth, permission)) {
    throw new AppError("FORBIDDEN", `Permission "${permission}" is required.`, 403, { code: "SECURITY_PERMISSION_REQUIRED", permission });
  }
}

export function verifyGraphRunPlanPreview(prompt: string, planKey: string): Promise<Array<{ node: string; agentKey: string; tool: string }>> {
  return getPlanMatrixRow(normalizePlanMatrixKey(planKey)).then((matrix) => derivePlanFromPrompt({ prompt }).map((step) => ({ node: step.node, agentKey: step.agentKey, tool: step.toolCall.tool })).slice(0, matrix.max_iterations_per_task > 0 ? matrix.max_iterations_per_task : undefined));
}

export { getPlanMatrixRow, normalizePlanMatrixKey, verifyTaskToken, AGENT_KEYS };
