export const EMERGENCY_SUBSYSTEMS = ["bff", "mcp_server", "agent_runtime", "terminal_broker", "preview_stream", "workspace_runtime", "external_identity"] as const;
export type EmergencySubsystem = (typeof EMERGENCY_SUBSYSTEMS)[number];
export type PropagationStatus = "pending" | "complete" | "failed" | "not_applicable";

export interface PropagationEntry {
  subsystem: EmergencySubsystem;
  status: PropagationStatus;
  detail?: string;
}

/** Phase 36-42 graph kill-switch confirmation (graph_thread_terminated within 5s SLA). */
export interface GraphTerminationEvidence {
  event: "graph_thread_terminated" | "not_applicable" | "failed";
  terminatedRunIds: string[];
  terminatedThreadIds: string[];
  withinSla: boolean;
}

export interface RevocationPort {
  /** Immediately denies new authorization requests for this session/user. */
  revokeAuthorization(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<void>;
  terminateSessions(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<{ terminatedSessionIds: string[] }>;
  cancelAgentRuns(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<number>;
  cancelTerminalRequests(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<number>;
  destroyRuntime(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<{ destroyedWorkspaceIds: string[] }>;
  closePreviewSessions(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<number>;
  revokeGrants(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<{ mcp: number; connectors: number; permissions: number }>;
  revokeTokens(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<{ local: boolean; external: "complete" | "pending" | "not_applicable"; detail?: string }>;
  suspendAccount?(input: { orgId: string; userId: string; reason: string }): Promise<void>;
  isolateWorkspace?(input: { orgId: string; reason: string }): Promise<void>;
  /** Phase 36-42: cancel graph threads, terminate checkpoints, revoke task tokens, confirm graph_thread_terminated. */
  terminateGraphRuns?(input: { orgId: string; userId: string | null; editorSessionId: string | null; reason: string }): Promise<GraphTerminationEvidence>;
}

export interface EmergencyActionResult {
  action: "terminate_agent" | "force_logout" | "suspend_account" | "isolate_workspace";
  orgId: string;
  editorSessionId: string | null;
  userId: string | null;
  propagation: PropagationEntry[];
  complete: boolean;
  durationMs: number;
  slaMs: number;
  slaMet: boolean;
  failedSubsystems: EmergencySubsystem[];
  graphTermination?: GraphTerminationEvidence;
}

export interface EmergencyExecutionOptions {
  orgId: string;
  editorSessionId?: string | null;
  userId?: string | null;
  reason: string;
  slaMs?: number;
  now?: () => number;
  /** Per-subsystem resolver so a test can simulate failures without affecting others. */
  port: RevocationPort;
}

async function track(subsystem: EmergencySubsystem, fn: () => Promise<{ status: PropagationStatus; detail?: string }>, timeoutMs = 4500): Promise<PropagationEntry> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${subsystem} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
    return { subsystem, status: result.status, ...(result.detail ? { detail: result.detail } : {}) };
  } catch (error) {
    return { subsystem, status: "failed", detail: error instanceof Error ? error.message : "subsystem failed" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function summarize(action: EmergencyActionResult["action"], options: EmergencyExecutionOptions, propagation: PropagationEntry[], startedAt: number, now: number, graphTermination?: GraphTerminationEvidence): EmergencyActionResult {
  const failedSubsystems = propagation.filter((p) => p.status === "failed" || p.status === "pending").map((p) => p.subsystem);
  const durationMs = now - startedAt;
  const slaMs = options.slaMs ?? 5000;
  return {
    action,
    orgId: options.orgId,
    editorSessionId: options.editorSessionId ?? null,
    userId: options.userId ?? null,
    propagation,
    complete: failedSubsystems.length === 0,
    durationMs,
    slaMs,
    slaMet: durationMs <= slaMs && failedSubsystems.length === 0,
    failedSubsystems,
    ...(graphTermination ? { graphTermination } : {}),
  };
}

/**
 * Phase 33 TERMINATE AI AGENT. Distributed operation: DB flag + actual runtime/capability/token/stream termination,
 * with per-subsystem confirmation. Never reports success until each platform subsystem confirms.
 */
export async function terminateAgent(options: EmergencyExecutionOptions): Promise<EmergencyActionResult> {
  const now = options.now ?? (() => Date.now());
  const started = now();
  const scope = { orgId: options.orgId, userId: options.userId ?? null, editorSessionId: options.editorSessionId ?? null, reason: options.reason };
  const port = options.port;
  let graphTermination: GraphTerminationEvidence | undefined;
  const slaMs = options.slaMs ?? 5000;
  const subTimeout = Math.max(250, Math.min(slaMs, 4500));
  const propagation = await Promise.all([
    track("bff", async () => {
      await port.revokeAuthorization(scope);
      const r = await port.terminateSessions(scope);
      return { status: "complete", detail: `${r.terminatedSessionIds.length} session(s) terminated` };
    }, subTimeout),
    track("agent_runtime", async () => {
      try {
        const count = await port.cancelAgentRuns(scope);
        let detail = `${count} run(s) cancelled`;
        if (port.terminateGraphRuns) {
          graphTermination = await port.terminateGraphRuns(scope);
          if (graphTermination.terminatedThreadIds.length > 0 || graphTermination.event === "graph_thread_terminated") {
            detail += `; ${graphTermination.terminatedThreadIds.length} graph thread(s) terminated (${graphTermination.event})`;
          }
          if (graphTermination.event === "failed" || !graphTermination.withinSla) return { status: "failed", detail: `${detail}; graph termination missed 5s SLA` };
        }
        return { status: "complete", detail };
      } catch (err) {
        if (port.terminateGraphRuns) graphTermination = { event: "failed", terminatedRunIds: [], terminatedThreadIds: [], withinSla: false };
        throw err;
      }
    }, subTimeout),
    track("terminal_broker", async () => { const count = await port.cancelTerminalRequests(scope); return { status: "complete", detail: `${count} request(s) cancelled` }; }, subTimeout),
    track("workspace_runtime", async () => { const r = await port.destroyRuntime(scope); return { status: "complete", detail: `${r.destroyedWorkspaceIds.length} workspace(s) destroyed` }; }, subTimeout),
    track("preview_stream", async () => { const count = await port.closePreviewSessions(scope); return { status: "complete", detail: `${count} preview(s) closed` }; }, subTimeout),
    track("mcp_server", async () => {
      const grants = await port.revokeGrants(scope);
      return { status: "complete", detail: `mcp ${grants.mcp}, connectors ${grants.connectors}, permissions ${grants.permissions}` };
    }, subTimeout),
    track("external_identity", async () => {
      const tokens = await port.revokeTokens(scope);
      if (!tokens.local) return { status: "failed", detail: "Local token revocation failed." };
      return { status: tokens.external === "not_applicable" ? "not_applicable" : tokens.external, ...(tokens.detail ? { detail: tokens.detail } : {}) };
    }, subTimeout),
  ]);
  return summarize("terminate_agent", options, propagation, started, now(), graphTermination);
}

/** Phase 33 FORCE LOGOUT SESSION: invalidate session, revoke credentials/tokens, close streams, require fresh auth. */
export async function forceLogout(options: EmergencyExecutionOptions): Promise<EmergencyActionResult> {
  const now = options.now ?? (() => Date.now());
  const started = now();
  const scope = { orgId: options.orgId, userId: options.userId ?? null, editorSessionId: options.editorSessionId ?? null, reason: options.reason };
  const port = options.port;
  let graphTermination: GraphTerminationEvidence | undefined;
  const slaMs = options.slaMs ?? 5000;
  const subTimeout = Math.max(250, Math.min(slaMs, 4500));
  const propagation = await Promise.all([
    track("bff", async () => { await port.revokeAuthorization(scope); const r = await port.terminateSessions(scope); return { status: "complete", detail: `${r.terminatedSessionIds.length} session(s) terminated` }; }, subTimeout),
    track("preview_stream", async () => { const count = await port.closePreviewSessions(scope); return { status: "complete", detail: `${count} preview(s) closed` }; }, subTimeout),
    track("terminal_broker", async () => { const count = await port.cancelTerminalRequests(scope); return { status: "complete", detail: `${count} request(s) cancelled` }; }, subTimeout),
    track("agent_runtime", async () => {
      try {
        const count = await port.cancelAgentRuns(scope);
        let detail = `${count} run(s) cancelled`;
        if (port.terminateGraphRuns) {
          graphTermination = await port.terminateGraphRuns(scope);
          if (graphTermination.terminatedThreadIds.length > 0 || graphTermination.event === "graph_thread_terminated") detail += `; ${graphTermination.terminatedThreadIds.length} graph thread(s) terminated (${graphTermination.event})`;
          if (graphTermination.event === "failed" || !graphTermination.withinSla) return { status: "failed", detail: `${detail}; graph termination missed 5s SLA` };
        }
        return { status: "complete", detail };
      } catch (err) {
        if (port.terminateGraphRuns) graphTermination = { event: "failed", terminatedRunIds: [], terminatedThreadIds: [], withinSla: false };
        throw err;
      }
    }, subTimeout),
    track("workspace_runtime", async () => { const r = await port.destroyRuntime(scope); return { status: "complete", detail: `${r.destroyedWorkspaceIds.length} workspace(s) destroyed` }; }, subTimeout),
    track("mcp_server", async () => { const grants = await port.revokeGrants(scope); return { status: "complete", detail: `mcp ${grants.mcp}, connectors ${grants.connectors}` }; }, subTimeout),
    track("external_identity", async () => {
      const tokens = await port.revokeTokens(scope);
      if (!tokens.local) return { status: "failed", detail: "Local token revocation failed." };
      return { status: tokens.external === "complete" ? "complete" : tokens.external === "not_applicable" ? "not_applicable" : "pending", ...(tokens.detail ? { detail: tokens.detail } : {}) };
    }, subTimeout),
  ]);
  return summarize("force_logout", options, propagation, started, now(), graphTermination);
}

/**
 * Phase 33 SUSPEND ACCOUNT: reversible state, terminates all active sessions, disables AI execution,
 * preserves project assets and financial records for forensic evidence. Requires explicit admin resume.
 */
export async function suspendAccount(options: EmergencyExecutionOptions & { userId: string }): Promise<EmergencyActionResult> {
  const now = options.now ?? (() => Date.now());
  const started = now();
  const scope = { orgId: options.orgId, userId: options.userId, editorSessionId: null, reason: options.reason };
  const port = options.port;
  let graphTermination: GraphTerminationEvidence | undefined;
  const slaMs = options.slaMs ?? 5000;
  const subTimeout = Math.max(250, Math.min(slaMs, 4500));
  const propagation = await Promise.all([
    track("bff", async () => {
      await port.revokeAuthorization(scope);
      if (!port.suspendAccount) return { status: "failed", detail: "suspendAccount hook is not implemented" };
      await port.suspendAccount({ orgId: options.orgId, userId: scope.userId, reason: options.reason });
      const r = await port.terminateSessions(scope);
      return { status: "complete", detail: `${r.terminatedSessionIds.length} session(s) terminated; data preserved` };
    }, subTimeout),
    track("agent_runtime", async () => {
      try {
        const count = await port.cancelAgentRuns(scope);
        let detail = `${count} run(s) cancelled`;
        if (port.terminateGraphRuns) {
          graphTermination = await port.terminateGraphRuns(scope);
          if (graphTermination.terminatedThreadIds.length > 0 || graphTermination.event === "graph_thread_terminated") detail += `; ${graphTermination.terminatedThreadIds.length} graph thread(s) terminated (${graphTermination.event})`;
          if (graphTermination.event === "failed" || !graphTermination.withinSla) return { status: "failed", detail: `${detail}; graph termination missed 5s SLA` };
        }
        return { status: "complete", detail };
      } catch (err) {
        if (port.terminateGraphRuns) graphTermination = { event: "failed", terminatedRunIds: [], terminatedThreadIds: [], withinSla: false };
        throw err;
      }
    }, subTimeout),
    track("terminal_broker", async () => { const count = await port.cancelTerminalRequests(scope); return { status: "complete", detail: `${count} request(s) cancelled` }; }, subTimeout),
    track("workspace_runtime", async () => { const r = await port.destroyRuntime(scope); return { status: "complete", detail: `${r.destroyedWorkspaceIds.length} workspace(s) destroyed` }; }, subTimeout),
    track("preview_stream", async () => { const count = await port.closePreviewSessions(scope); return { status: "complete", detail: `${count} preview(s) closed` }; }, subTimeout),
    track("mcp_server", async () => { const grants = await port.revokeGrants(scope); return { status: "complete", detail: `mcp ${grants.mcp}, connectors ${grants.connectors}` }; }, subTimeout),
    track("external_identity", async () => {
      const tokens = await port.revokeTokens(scope);
      if (!tokens.local) return { status: "failed", detail: "Local token revocation failed." };
      return { status: tokens.external === "complete" ? "complete" : tokens.external === "not_applicable" ? "not_applicable" : "pending", ...(tokens.detail ? { detail: tokens.detail } : {}) };
    }, subTimeout),
  ]);
  return summarize("suspend_account", options, propagation, started, now(), graphTermination);
}

/** Phase 33 ISOLATE WORKSPACE: quarantines workspace agent/terminal/preview/external access without deleting data. */
export async function isolateWorkspace(options: EmergencyExecutionOptions): Promise<EmergencyActionResult> {
  const now = options.now ?? (() => Date.now());
  const started = now();
  const scope = { orgId: options.orgId, userId: options.userId ?? null, editorSessionId: options.editorSessionId ?? null, reason: options.reason };
  const port = options.port;
  let graphTermination: GraphTerminationEvidence | undefined;
  const slaMs = options.slaMs ?? 5000;
  const subTimeout = Math.max(250, Math.min(slaMs, 4500));
  const propagation = await Promise.all([
    track("bff", async () => {
      await port.revokeAuthorization(scope);
      if (!port.isolateWorkspace) return { status: "failed", detail: "isolateWorkspace hook is not implemented" };
      await port.isolateWorkspace({ orgId: options.orgId, reason: options.reason });
      const r = await port.terminateSessions(scope);
      return { status: "complete", detail: `${r.terminatedSessionIds.length} session(s) terminated; workspace quarantined` };
    }, subTimeout),
    track("agent_runtime", async () => {
      try {
        const count = await port.cancelAgentRuns(scope);
        let detail = `${count} run(s) cancelled`;
        if (port.terminateGraphRuns) {
          graphTermination = await port.terminateGraphRuns(scope);
          if (graphTermination.terminatedThreadIds.length > 0 || graphTermination.event === "graph_thread_terminated") detail += `; ${graphTermination.terminatedThreadIds.length} graph thread(s) suspended (${graphTermination.event})`;
          if (graphTermination.event === "failed" || !graphTermination.withinSla) return { status: "failed", detail: `${detail}; graph termination missed 5s SLA` };
        }
        return { status: "complete", detail };
      } catch (err) {
        if (port.terminateGraphRuns) graphTermination = { event: "failed", terminatedRunIds: [], terminatedThreadIds: [], withinSla: false };
        throw err;
      }
    }, subTimeout),
    track("terminal_broker", async () => { const count = await port.cancelTerminalRequests(scope); return { status: "complete", detail: `${count} request(s) cancelled` }; }, subTimeout),
    track("workspace_runtime", async () => { const r = await port.destroyRuntime(scope); return { status: "complete", detail: `${r.destroyedWorkspaceIds.length} workspace(s) destroyed; snapshot preserved` }; }, subTimeout),
    track("preview_stream", async () => { const count = await port.closePreviewSessions(scope); return { status: "complete", detail: `${count} preview(s) closed` }; }, subTimeout),
    track("mcp_server", async () => { const grants = await port.revokeGrants(scope); return { status: "complete", detail: `mcp ${grants.mcp}, connectors ${grants.connectors}` }; }, subTimeout),
    track("external_identity", async () => {
      const tokens = await port.revokeTokens(scope);
      if (!tokens.local) return { status: "failed", detail: "Local token revocation failed." };
      return { status: tokens.external === "complete" ? "complete" : tokens.external === "not_applicable" ? "not_applicable" : "pending", ...(tokens.detail ? { detail: tokens.detail } : {}) };
    }, subTimeout),
  ]);
  return summarize("isolate_workspace", options, propagation, started, now(), graphTermination);
}

/** Verification check for a terminated session: every required subsystem must confirm. */
export interface TerminationCheckInput {
  sessionStatus: string;
  agentRunStatuses: string[];
  terminalRequestStatuses: string[];
  workspaceStatuses: string[];
  previewStatuses: string[];
  mcpGrantRevoked: boolean;
  connectorGrantRevoked: boolean;
  tokensRevoked?: boolean;
  graphTerminated?: boolean;
}

export function verifyTerminationState(input: TerminationCheckInput): { status: "verified" | "incomplete"; checks: Record<string, boolean> } {
  const checks: Record<string, boolean> = {
    editor_session_terminated: input.sessionStatus === "TERMINATED",
    agent_runs_cancelled: input.agentRunStatuses.every((s) => s === "CANCELLED" || s === "FAILED" || s === "COMPLETED"),
    terminal_requests_cancelled: input.terminalRequestStatuses.every((s) => s === "cancelled" || s === "denied" || s === "succeeded" || s === "failed" || s === "timeout"),
    runtime_destroyed: input.workspaceStatuses.every((s) => s === "DESTROYED"),
    preview_sessions_closed: input.previewStatuses.every((s) => s === "closed"),
    mcp_grants_revoked: input.mcpGrantRevoked,
    connector_grants_revoked: input.connectorGrantRevoked,
    tokens_revoked: input.tokensRevoked !== false,
    graph_terminated: input.graphTerminated !== false,
  };
  const status = Object.values(checks).every(Boolean) ? "verified" : "incomplete";
  return { status, checks };
}
