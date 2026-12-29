import { randomUUID } from "node:crypto";
import { getStore, nowIso } from "@getlayers/db";
import { isSensitivePath, redactSecrets } from "@getlayers/context-security";
import { validateStaticArtifact } from "@getlayers/sandbox";
import { AppError, type AuthContext, type ProjectRow } from "@getlayers/shared";
import { acquireWorkspaceLock, releaseWorkspaceLock } from "@/features/editor-platform/locks";
import { createCheckpoint } from "@/features/editor-platform/checkpoints";
import { extractRequirements, recordRequirementLedger, summarizeRequirementLedger } from "@/features/editor-platform/requirements";
import { closeBrowserForRun } from "./browser";
import { createConfiguredHarnessModel } from "./configured-model";
import { createDeterministicHarnessModel } from "./deterministic-model";
import { buildHarnessMemoryContext, compactHarnessHistory, recordHarnessRunMemory } from "./memory";
import { executeRegisteredHarnessTool, getHarnessTool, summarizeToolArgs, toolRequiresApproval } from "./registry";
import {
  DEFAULT_HARNESS_LIMITS,
  type HarnessEventSink,
  type HarnessModelAdapter,
  type HarnessPendingApproval,
  type HarnessPermissionMode,
  type HarnessRunLimits,
  type HarnessRunState,
  type HarnessToolCallRequest,
  type HarnessToolContext,
  type HarnessToolResult,
} from "./types";
import { materializeWorkspace, workspaceRootFor } from "./workspace";

const TERMINAL_STATES: HarnessRunState[] = ["COMPLETED", "PARTIALLY_COMPLETED", "FAILED", "CANCELLED"];
const activeControllers = new Map<string, AbortController>();
const eventQueues = new Map<string, Promise<unknown>>();

function serializeRunEvent<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const previous = eventQueues.get(runId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  eventQueues.set(runId, next);
  return next.finally(() => {
    if (eventQueues.get(runId) === next) eventQueues.delete(runId);
  }) as Promise<T>;
}

function parsePermissionMode(value: unknown): HarnessPermissionMode {
  return value === "plan" || value === "advanced" || value === "workspace_auto" ? value : "workspace_auto";
}

function parseLimits(value: unknown): HarnessRunLimits {
  const source = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const num = (key: keyof HarnessRunLimits, fallback: number, min: number, max: number): number => {
    const raw = Number(source[key]);
    return Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.trunc(raw))) : fallback;
  };
  return {
    maxTurns: num("maxTurns", DEFAULT_HARNESS_LIMITS.maxTurns, 1, 24),
    maxToolCalls: num("maxToolCalls", DEFAULT_HARNESS_LIMITS.maxToolCalls, 1, 100),
    maxDurationMs: num("maxDurationMs", DEFAULT_HARNESS_LIMITS.maxDurationMs, 5_000, 300_000),
    maxCommandMs: num("maxCommandMs", DEFAULT_HARNESS_LIMITS.maxCommandMs, 1_000, 120_000),
    maxRepairAttempts: num("maxRepairAttempts", DEFAULT_HARNESS_LIMITS.maxRepairAttempts, 0, 4),
    maxSubagents: num("maxSubagents", DEFAULT_HARNESS_LIMITS.maxSubagents, 0, 4),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object" && !Array.isArray(entry))) : [];
}

export async function emitRunEvent(orgId: string, projectId: string, runId: string, eventType: string, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return serializeRunEvent(runId, async () => {
    const store = getStore();
    const redacted = redactObject(payload);
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const latest = await store.list<Record<string, unknown>>("agent_harness_events", { run_id: runId }, { orderBy: "sequence", ascending: false, limit: 1 });
      const sequence = Number(latest[0]?.sequence ?? 0) + 1;
      try {
        return await store.insertRow("agent_harness_events", {
          org_id: orgId,
          project_id: projectId,
          run_id: runId,
          sequence,
          event_type: eventType,
          payload: redacted,
        });
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Could not persist harness event.");
  });
}

function redactObject(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[truncated]";
  if (typeof value === "string") return redactSecrets(value).text.slice(0, 2000);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 40).map((entry) => redactObject(entry, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      if (/password|secret|token|credential|api[_-]?key|content|replace/i.test(key)) out[key] = "[withheld]";
      else out[key] = redactObject(entry, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, 200);
}

async function loadOwnedRun(auth: AuthContext, runIdInput: string): Promise<{ run: Record<string, unknown>; project: ProjectRow; projectId: string }> {
  const runId = String(runIdInput ?? "").trim();
  if (!runId || runId.length > 160 || runId.includes("/") || runId.includes("\\") || runId.includes("..")) throw new AppError("VALIDATION_ERROR", "Invalid harness run id.", 400);
  const store = getStore();
  const run = await store.getOne<Record<string, unknown>>("agent_harness_runs", { id: runId, org_id: auth.orgId });
  if (!run) throw new AppError("NOT_FOUND", "Harness run not found.", 404);
  if (typeof run.user_id === "string" && run.user_id !== auth.userId && !auth.isPlatformAdmin) throw new AppError("FORBIDDEN", "You do not have access to this harness run.", 403);
  const { project } = await import("@/features/editor-platform/access").then((mod) => mod.requireEditorProject(auth, String(run.project_id)));
  return { run, project, projectId: project.id };
}

function sanitizeRunMessages(messages: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return messages.slice(-120).map((message) => {
    const role = String(message.role ?? "system");
    if (role === "assistant") {
      const calls = Array.isArray(message.toolCalls) ? (message.toolCalls as Array<Record<string, unknown>>).map((call) => ({ id: call.id ?? null, tool: String(call.tool ?? ""), argsSummary: call.argsSummary ?? {} })) : [];
      return { role, content: redactSecrets(String(message.content ?? "")).text.slice(0, 1200), toolCalls: calls, turn: message.turn ?? null };
    }
    if (role === "tool") {
      return { role, toolCallId: message.toolCallId ?? null, tool: message.tool ?? null, ok: message.ok !== false, errorCode: message.errorCode ?? null, summary: redactSecrets(String(message.summary ?? "")).text.slice(0, 800) };
    }
    return { role, content: redactSecrets(String(message.content ?? "")).text.slice(0, 1200) };
  });
}

export async function getHarnessRunView(auth: AuthContext, runIdInput: string): Promise<Record<string, unknown>> {
  const { run, project } = await loadOwnedRun(auth, runIdInput);
  const store = getStore();
  const runId = String(run.id);
  const [toolCalls, approvals, events, subagents] = await Promise.all([
    store.list<Record<string, unknown>>("agent_harness_tool_calls", { run_id: runId }, { orderBy: "created_at", ascending: true, limit: 200 }),
    store.list<Record<string, unknown>>("agent_harness_approvals", { run_id: runId }, { orderBy: "created_at", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("agent_harness_events", { run_id: runId }, { orderBy: "sequence", ascending: true, limit: 200 }),
    store.list<Record<string, unknown>>("agent_harness_subagents", { parent_run_id: runId }, { orderBy: "created_at", ascending: true, limit: 50 }),
  ]);
  const pending = run.pending_approval && typeof run.pending_approval === "object" ? (run.pending_approval as Record<string, unknown>) : null;
  const metadata = asRecord(run.metadata);
  const limits = parseLimits(metadata.limits);
  return {
    id: runId,
    projectId: project.id,
    userId: run.user_id ?? null,
    threadId: String(run.thread_id ?? ""),
    permissionMode: parsePermissionMode(run.permission_mode),
    state: String(run.state ?? "QUEUED") as HarnessRunState,
    terminal: TERMINAL_STATES.includes(String(run.state ?? "") as HarnessRunState),
    objective: String(run.objective ?? ""),
    prompt: String(run.prompt ?? ""),
    plan: asRecord(run.plan),
    requirements: Array.isArray(run.requirements) ? run.requirements : [],
    messages: sanitizeRunMessages(asArray(run.messages)),
    toolCallCount: Number(run.tool_call_count ?? 0),
    turnCount: Number(run.turn_count ?? 0),
    limits,
    pendingApproval: pending
      ? {
          toolCallId: String(pending.toolCallId ?? ""),
          toolId: String(pending.toolId ?? ""),
          risk: String(pending.risk ?? ""),
          argsSummary: asRecord(pending.argsSummary),
          reason: String(pending.reason ?? ""),
        }
      : null,
    checkpointId: run.checkpoint_id ? String(run.checkpoint_id) : null,
    summary: run.summary ? redactSecrets(String(run.summary)).text : null,
    error: run.error ? redactSecrets(String(run.error)).text : null,
    tokenInput: Number(run.token_input ?? 0),
    tokenOutput: Number(run.token_output ?? 0),
    costEstimate: Number(run.cost_estimate ?? 0),
    startedAt: run.started_at ?? null,
    finishedAt: run.finished_at ?? null,
    cancelledAt: run.cancelled_at ?? null,
    createdAt: run.created_at ?? null,
    updatedAt: run.updated_at ?? null,
    toolCalls: toolCalls.map((call) => ({
      id: String(call.id),
      toolCallId: String(call.tool_call_id ?? ""),
      toolId: String(call.tool_id ?? ""),
      category: String(call.category ?? ""),
      risk: String(call.risk ?? ""),
      turnIndex: Number(call.turn_index ?? 0),
      status: String(call.status ?? ""),
      policyResult: String(call.policy_result ?? ""),
      argsSummary: asRecord(call.args_summary),
      resultSummary: call.result_summary ? redactSecrets(String(call.result_summary)).text : null,
      errorCode: call.error_code ?? null,
      durationMs: call.duration_ms ?? null,
      startedAt: call.started_at ?? null,
      finishedAt: call.finished_at ?? null,
    })),
    approvals: approvals.map((approval) => ({
      id: String(approval.id),
      toolCallId: String(approval.tool_call_id ?? ""),
      toolId: String(approval.tool_id ?? ""),
      risk: String(approval.risk ?? ""),
      argsSummary: asRecord(approval.args_summary),
      reason: String(approval.reason ?? ""),
      status: String(approval.status ?? ""),
      decidedAt: approval.decided_at ?? null,
      expiresAt: approval.expires_at ?? null,
      createdAt: approval.created_at ?? null,
    })),
    events: events.map((event) => ({
      id: String(event.id),
      sequence: Number(event.sequence ?? 0),
      type: String(event.event_type ?? ""),
      payload: asRecord(event.payload),
      createdAt: event.created_at ?? null,
    })),
    subagents: subagents.map((subagent) => ({
      id: String(subagent.id),
      role: String(subagent.role ?? ""),
      task: String(subagent.task ?? ""),
      status: String(subagent.status ?? ""),
      allowedTools: Array.isArray(subagent.allowed_tools) ? subagent.allowed_tools.map(String) : [],
      result: asRecord(subagent.result),
      error: subagent.error ?? null,
    })),
    changedPaths: Array.isArray(metadata.changedPaths) ? (metadata.changedPaths as unknown[]).map(String) : [],
  };
}

export async function listHarnessRuns(auth: AuthContext, projectId: string, threadId?: string | null): Promise<Array<Record<string, unknown>>> {
  const { project } = await import("@/features/editor-platform/access").then((mod) => mod.requireEditorProject(auth, projectId));
  const filter: Record<string, unknown> = { org_id: auth.orgId, project_id: project.id };
  if (threadId) filter.thread_id = threadId;
  const rows = await getStore().list<Record<string, unknown>>("agent_harness_runs", filter, { orderBy: "created_at", ascending: false, limit: 30 });
  return Promise.all(rows.map((row) => getHarnessRunView(auth, String(row.id))));
}

export async function createHarnessRun(input: {
  auth: AuthContext;
  projectId: string;
  prompt: string;
  permissionMode?: HarnessPermissionMode | undefined;
  threadId?: string | null | undefined;
  limits?: {
    maxTurns?: number | undefined;
    maxToolCalls?: number | undefined;
    maxDurationMs?: number | undefined;
    maxCommandMs?: number | undefined;
    maxRepairAttempts?: number | undefined;
    maxSubagents?: number | undefined;
  } | undefined;
  modelAdapter?: "builtin" | "configured" | undefined;
  parentRunId?: string | null | undefined;
}): Promise<Record<string, unknown>> {
  const { project } = await import("@/features/editor-platform/access").then((mod) => mod.requireEditorProject(input.auth, input.projectId));
  const prompt = String(input.prompt ?? "").trim();
  if (prompt.length < 2 || prompt.length > 8000) throw new AppError("VALIDATION_ERROR", "Prompt must be between 2 and 8000 characters.", 400);
  const permissionMode = parsePermissionMode(input.permissionMode ?? "workspace_auto");
  const limits = parseLimits(input.limits ?? {});
  const threadId = (input.threadId ?? "").trim().slice(0, 160) || randomUUID();
  const store = getStore();
  const extracted = extractRequirements(prompt).map((requirement, index) => ({ index, description: requirement.description, status: "pending", passed: false }));
  const run = await store.insertRow("agent_harness_runs", {
    org_id: input.auth.orgId,
    project_id: project.id,
    user_id: input.auth.userId,
    editor_session_id: null,
    thread_id: threadId,
    permission_mode: permissionMode,
    state: "QUEUED",
    objective: prompt.slice(0, 500),
    prompt,
    plan: { steps: [] },
    requirements: extracted,
    messages: [{ role: "user", content: prompt }],
    tool_budget: limits.maxToolCalls,
    max_turns: limits.maxTurns,
    turn_count: 0,
    tool_call_count: 0,
    pending_approval: null,
    checkpoint_id: null,
    parent_run_id: input.parentRunId ?? null,
    summary: null,
    error: null,
    token_input: 0,
    token_output: 0,
    cost_estimate: 0,
    metadata: { limits, changedPaths: [], repairAttempts: 0, modelAdapter: input.modelAdapter ?? "builtin" },
    started_at: null,
    cancelled_at: null,
    finished_at: null,
    updated_at: nowIso(),
  });
  const runId = String(run.id);
  await emitRunEvent(input.auth.orgId, project.id, runId, "agent.run.started", { objective: prompt.slice(0, 200), permissionMode, threadId });
  return getHarnessRunView(input.auth, runId);
}

export async function executeHarnessRun(
  runId: string,
  auth: AuthContext,
  options: { model?: HarnessModelAdapter; signal?: AbortSignal; resumeCalls?: HarnessToolCallRequest[]; approvedCallIds?: string[]; rejectedCallIds?: string[] } = {},
): Promise<Record<string, unknown>> {
  const store = getStore();
  const loaded = await loadOwnedRun(auth, runId);
  const project = loaded.project;
  let run = loaded.run;
  const state = String(run.state ?? "QUEUED") as HarnessRunState;
  if (TERMINAL_STATES.includes(state) || state === "AWAITING_APPROVAL" || (state === "PAUSED" && !options.resumeCalls)) {
    return getHarnessRunView(auth, runId);
  }
  const permissionMode = parsePermissionMode(run.permission_mode);
  const metadata = asRecord(run.metadata);
  const limits = parseLimits(metadata.limits);
  const model = options.model ?? (metadata.modelAdapter === "configured" ? createConfiguredHarnessModel(auth, project.id) : createDeterministicHarnessModel());
  const prompt = String(run.prompt ?? "");
  const messages: Array<Record<string, unknown>> = asArray(run.messages);
  let toolCallCount = Number(run.tool_call_count ?? 0);
  let turnCount = Number(run.turn_count ?? 0);
  let tokenInput = Number(run.token_input ?? 0);
  let tokenOutput = Number(run.token_output ?? 0);
  let costEstimate = Number(run.cost_estimate ?? 0);
  let repairAttempts = Number(metadata.repairAttempts ?? 0);
  const changedPaths = new Set<string>(Array.isArray(metadata.changedPaths) ? (metadata.changedPaths as unknown[]).map(String) : []);
  const approvedIds = new Set<string>(options.approvedCallIds ?? []);
  const rejectedIds = new Set<string>(options.rejectedCallIds ?? []);
  let pendingResumeCalls: HarnessToolCallRequest[] | null = options.resumeCalls && options.resumeCalls.length > 0 ? options.resumeCalls : null;
  const startedAtMs = Date.now();

  let lock: Awaited<ReturnType<typeof acquireWorkspaceLock>>;
  try {
    lock = await acquireWorkspaceLock({ auth, projectId: project.id, lockKey: "workspace", taskType: "harness", runId, ttlSeconds: 300, allowReuse: false });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 1000) : "Workspace lock could not be acquired.";
    const now = nowIso();
    await store.updateRows("agent_harness_runs", { id: runId }, {
      state: "FAILED",
      summary: `Harness run could not start: ${message.slice(0, 300)}`,
      error: message,
      finished_at: now,
      updated_at: now,
    }).catch(() => undefined);
    await emitRunEvent(auth.orgId, project.id, runId, "agent.run.failed", { state: "FAILED", error: message.slice(0, 400) }).catch(() => undefined);
    throw error;
  }
  const controller = new AbortController();
  activeControllers.set(runId, controller);
  let linkedAbort: (() => void) | null = null;
  if (options.signal) {
    linkedAbort = () => controller.abort();
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener("abort", linkedAbort, { once: true });
  }
  const workspaceRoot = workspaceRootFor(auth, project.id);
  const eventSink: HarnessEventSink = {
    emit: async (eventType, payload) => {
      await emitRunEvent(auth.orgId, project.id, runId, eventType, payload);
    },
  };
  const ctx: HarnessToolContext = {
    auth,
    project,
    runId,
    threadId: String(run.thread_id ?? runId),
    permissionMode,
    signal: controller.signal,
    events: eventSink,
    workspaceRoot,
  };

  const updateRun = async (patch: Record<string, unknown>): Promise<void> => {
    const updated = await store.updateRows("agent_harness_runs", { id: runId }, { ...patch, updated_at: nowIso() });
    if (updated[0]) run = updated[0];
  };

  const currentState = async (): Promise<HarnessRunState> => {
    const fresh = await store.getOne<Record<string, unknown>>("agent_harness_runs", { id: runId });
    if (fresh) run = fresh;
    return String(run.state ?? "EXECUTING") as HarnessRunState;
  };

  const setState = async (next: HarnessRunState, detail: Record<string, unknown> = {}): Promise<void> => {
    await updateRun({ state: next });
    await emitRunEvent(auth.orgId, project.id, runId, `agent.run.state.${next.toLowerCase()}`, { state: next, ...detail });
  };

  const finalize = async (finalState: HarnessRunState, summary: string, error: string | null = null): Promise<Record<string, unknown>> => {
    const finishedAt = nowIso();
    await updateRun({
      state: finalState,
      summary: redactSecrets(summary).text.slice(0, 4000),
      error: error ? redactSecrets(error).text.slice(0, 2000) : null,
      finished_at: finishedAt,
      ...(finalState === "CANCELLED" ? { cancelled_at: finishedAt } : {}),
      token_input: tokenInput,
      token_output: tokenOutput,
      cost_estimate: costEstimate,
      messages: compactHarnessHistory(messages, 120),
      metadata: { ...asRecord(run.metadata), limits, changedPaths: Array.from(changedPaths), repairAttempts },
    });
    await emitRunEvent(auth.orgId, project.id, runId, finalState === "COMPLETED" || finalState === "PARTIALLY_COMPLETED" ? "agent.run.completed" : finalState === "CANCELLED" ? "agent.run.cancelled" : "agent.run.failed", {
      state: finalState,
      summary: summary.slice(0, 400),
      changedPaths: Array.from(changedPaths),
      toolCallCount,
      turnCount,
    });
    const toolIds = (await store.list<Record<string, unknown>>("agent_harness_tool_calls", { run_id: runId }, { limit: 200 })).map((row) => String(row.tool_id ?? ""));
    await recordHarnessRunMemory({ auth, projectId: project.id, runId, prompt, summary, toolIds, changedPaths: Array.from(changedPaths), state: finalState }).catch(() => undefined);
    await store.insertRow("editor_performance_metrics", {
      org_id: auth.orgId,
      project_id: project.id,
      run_id: runId,
      metric_key: "harness.run.duration",
      metric_value: Date.now() - startedAtMs,
      unit: "ms",
      metadata: { state: finalState, turnCount, toolCallCount, changedFiles: changedPaths.size, repairAttempts },
    }).catch(() => undefined);
    if (changedPaths.size > 0 && finalState !== "FAILED" && finalState !== "CANCELLED") {
      try {
        const checkpoint = await createCheckpoint({ auth, projectId: project.id, label: `harness-${finalState.toLowerCase()}`, runId, metadata: { source: "harness", state: finalState } });
        await updateRun({ checkpoint_id: checkpoint.id });
      } catch {
        // checkpoint failure must not hide the completed run result
      }
    }
    return getHarnessRunView(auth, runId);
  };

  const compactToolData = (value: Record<string, unknown> | undefined): Record<string, unknown> => {
    if (!value) return {};
    const serialized = JSON.stringify(value);
    if (serialized.length <= 24_000) return value;
    return { truncated: true, preview: serialized.slice(0, 12_000), originalLength: serialized.length };
  };

  const processToolCalls = async (
    calls: HarnessToolCallRequest[],
    preApproved: Set<string>,
  ): Promise<{ paused: boolean; results: Array<{ callId: string; tool: string; ok: boolean; errorCode?: string; summary: string }>; budgetExceeded: boolean }> => {
    const results: Array<{ callId: string; tool: string; ok: boolean; errorCode?: string; summary: string }> = [];
    for (let index = 0; index < calls.length; index += 1) {
      const call = calls[index]!;
      if (controller.signal.aborted || (await currentState()) === "CANCELLED") throw new AppError("STUDIO_CANCELLED", "Harness run was cancelled.", 409);
      if (toolCallCount >= limits.maxToolCalls) {
        return { paused: false, results, budgetExceeded: true };
      }
      const callId = (call.id && call.id.length <= 120 ? call.id : `call_${randomUUID()}`).replace(/[^A-Za-z0-9_.:-]/g, "_");
      const toolId = String(call.tool ?? "");
      const args = call.args && typeof call.args === "object" && !Array.isArray(call.args) ? call.args : {};
      const argsSummary = summarizeToolArgs(args);
      const tool = getHarnessTool(toolId);
      if (!tool) {
        const rowId = randomUUID();
        await store.insertRow("agent_harness_tool_calls", {
          id: rowId,
          org_id: auth.orgId,
          project_id: project.id,
          run_id: runId,
          turn_index: turnCount,
          tool_call_id: callId,
          tool_id: toolId || "unknown",
          category: "unknown",
          risk: "read",
          args_summary: argsSummary,
          status: "denied",
          policy_result: "denied",
          result_summary: "Unknown tool.",
          error_code: "UNKNOWN_TOOL",
          output_meta: {},
          started_at: nowIso(),
          finished_at: nowIso(),
        });
        await emitRunEvent(auth.orgId, project.id, runId, "agent.tool.requested", { toolCallId: callId, toolId, argsSummary });
        await emitRunEvent(auth.orgId, project.id, runId, "agent.tool.completed", { toolCallId: callId, toolId, ok: false, errorCode: "UNKNOWN_TOOL", summary: "Unknown tool." });
        messages.push({ role: "tool", toolCallId: callId, tool: toolId, ok: false, errorCode: "UNKNOWN_TOOL", summary: `Unknown tool "${toolId}".`, data: {} });
        results.push({ callId, tool: toolId, ok: false, errorCode: "UNKNOWN_TOOL", summary: `Unknown tool "${toolId}".` });
        continue;
      }
      const needsApproval = toolRequiresApproval(tool, args, permissionMode);
      if (needsApproval && !preApproved.has(callId)) {
        const existing = await store.getOne<Record<string, unknown>>("agent_harness_approvals", { run_id: runId, tool_call_id: callId });
        const reason = `${tool.risk} tool "${tool.id}" requires explicit user approval in ${permissionMode} mode.`;
        if (!existing) {
          const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
          await store.insertRow("agent_harness_approvals", {
            id: randomUUID(),
            org_id: auth.orgId,
            project_id: project.id,
            run_id: runId,
            user_id: auth.userId,
            tool_call_id: callId,
            tool_id: tool.id,
            risk: tool.risk,
            args_summary: argsSummary,
            reason,
            status: "pending",
            decided_by: null,
            decided_at: null,
            expires_at: expiresAt,
            metadata: { category: tool.category },
            updated_at: nowIso(),
          });
          await store.insertRow("agent_harness_tool_calls", {
            id: randomUUID(),
            org_id: auth.orgId,
            project_id: project.id,
            run_id: runId,
            turn_index: turnCount,
            tool_call_id: callId,
            tool_id: tool.id,
            category: tool.category,
            risk: tool.risk,
            args_summary: argsSummary,
            status: "awaiting_approval",
            policy_result: "pending_approval",
            result_summary: reason,
            error_code: "APPROVAL_REQUIRED",
            output_meta: {},
            started_at: nowIso(),
            finished_at: null,
          });
        }
        const remainingCalls: HarnessToolCallRequest[] = calls.slice(index).map((entry, offset) => ({
          ...entry,
          id: index === 0 && offset === 0 && entry.id ? entry.id : entry.id ?? `call_${randomUUID()}`,
        }));
        if (remainingCalls[0]) remainingCalls[0].id = callId;
        const pending: HarnessPendingApproval = {
          toolCallId: callId,
          toolId: tool.id,
          risk: tool.risk,
          args,
          argsSummary,
          reason,
          remainingCalls,
          turnIndex: turnCount,
        };
        await updateRun({ state: "AWAITING_APPROVAL", pending_approval: pending as unknown as Record<string, unknown> });
        await emitRunEvent(auth.orgId, project.id, runId, "agent.tool.approval_required", { toolCallId: callId, toolId: tool.id, risk: tool.risk, argsSummary, reason });
        return { paused: true, results, budgetExceeded: false };
      }
      if (rejectedIds.has(callId)) {
        const rowId = randomUUID();
        await store.updateRows("agent_harness_tool_calls", { run_id: runId, tool_call_id: callId }, { status: "denied", policy_result: "rejected", result_summary: "Rejected by user.", error_code: "APPROVAL_REJECTED", finished_at: nowIso() }).catch(() => 0);
        await store.insertRow("agent_harness_tool_calls", {
          id: rowId,
          org_id: auth.orgId,
          project_id: project.id,
          run_id: runId,
          turn_index: turnCount,
          tool_call_id: `${callId}:rejected`,
          tool_id: tool.id,
          category: tool.category,
          risk: tool.risk,
          args_summary: argsSummary,
          status: "denied",
          policy_result: "rejected",
          result_summary: "Rejected by user.",
          error_code: "APPROVAL_REJECTED",
          output_meta: {},
          started_at: nowIso(),
          finished_at: nowIso(),
        });
        messages.push({ role: "tool", toolCallId: callId, tool: tool.id, ok: false, errorCode: "APPROVAL_REJECTED", summary: "User rejected this operation.", data: {} });
        results.push({ callId, tool: tool.id, ok: false, errorCode: "APPROVAL_REJECTED", summary: "User rejected this operation." });
        continue;
      }
      const existingCallRow = await store.getOne<Record<string, unknown>>("agent_harness_tool_calls", { run_id: runId, tool_call_id: callId });
      const rowId = existingCallRow ? String(existingCallRow.id) : randomUUID();
      const started = Date.now();
      if (existingCallRow) {
        await store.updateRows("agent_harness_tool_calls", { id: rowId }, { status: "approved", policy_result: "approved", turn_index: turnCount, args_summary: argsSummary });
      } else {
        await store.insertRow("agent_harness_tool_calls", {
          id: rowId,
          org_id: auth.orgId,
          project_id: project.id,
          run_id: runId,
          turn_index: turnCount,
          tool_call_id: callId,
          tool_id: tool.id,
          category: tool.category,
          risk: tool.risk,
          args_summary: argsSummary,
          status: "requested",
          policy_result: "pending",
          result_summary: null,
          error_code: null,
          output_meta: {},
          started_at: nowIso(),
          finished_at: null,
        });
      }
      await emitRunEvent(auth.orgId, project.id, runId, "agent.tool.requested", { toolCallId: callId, toolId: tool.id, category: tool.category, risk: tool.risk, argsSummary });
      await store.updateRows("agent_harness_tool_calls", { id: rowId }, { status: "running", policy_result: "allowed", started_at: nowIso() });
      await emitRunEvent(auth.orgId, project.id, runId, "agent.tool.started", { toolCallId: callId, toolId: tool.id });
      let result: HarnessToolResult;
      try {
        const executed = await executeRegisteredHarnessTool({ toolId: tool.id, args, ctx });
        result = executed.result;
      } catch (error) {
        const appError = error instanceof AppError ? error : null;
        const details = appError?.details && typeof appError.details === "object" && !Array.isArray(appError.details) ? (appError.details as Record<string, unknown>) : {};
        const detailCode = typeof details.code === "string" ? details.code : null;
        result = {
          ok: false,
          errorCode: detailCode ?? appError?.code ?? "TOOL_ERROR",
          summary: appError?.message ?? (error instanceof Error ? error.message : "Tool execution failed."),
          data: {},
        };
      }
      const durationMs = Date.now() - started;
      const ok = result.ok !== false;
      toolCallCount += 1;
      const newChanged = (result.changedPaths ?? []).filter((path) => path && !isSensitivePath(path));
      for (const path of newChanged) changedPaths.add(path);
      await store.updateRows("agent_harness_tool_calls", { id: rowId }, {
        status: ok ? "completed" : "failed",
        policy_result: "allowed",
        result_summary: redactSecrets(result.summary ?? "").text.slice(0, 800),
        error_code: ok ? null : result.errorCode ?? "TOOL_FAILED",
        output_meta: { changedPaths: newChanged, artifacts: result.artifacts ?? [], exitCode: result.exitCode ?? null, durationMs },
        duration_ms: durationMs,
        finished_at: nowIso(),
      });
      await emitRunEvent(auth.orgId, project.id, runId, "agent.tool.completed", { toolCallId: callId, toolId: tool.id, ok, errorCode: result.errorCode ?? null, summary: result.summary.slice(0, 300), changedPaths: newChanged, durationMs });
      for (const path of newChanged) {
        const eventType = tool.id === "workspace_delete_file" ? "agent.file.deleted" : result.data && (result.data as Record<string, unknown>).created === true ? "agent.file.created" : "agent.file.modified";
        await emitRunEvent(auth.orgId, project.id, runId, eventType, { path, tool: tool.id });
      }
      messages.push({ role: "tool", toolCallId: callId, tool: tool.id, ok, errorCode: result.errorCode ?? null, summary: result.summary.slice(0, 800), data: compactToolData(result.data) });
      results.push({ callId, tool: tool.id, ok, ...(result.errorCode ? { errorCode: result.errorCode } : {}), summary: result.summary.slice(0, 800) });
    }
    await updateRun({ tool_call_count: toolCallCount, messages: compactHarnessHistory(messages, 200), metadata: { ...asRecord(run.metadata), limits, changedPaths: Array.from(changedPaths), repairAttempts } });
    return { paused: false, results, budgetExceeded: false };
  };

  const verifyAndRecord = async (modelSummary: string): Promise<{ ok: boolean; detail: string; checks: Array<Record<string, unknown>>; requirementSummary: ReturnType<typeof summarizeRequirementLedger> }> => {
    const files = (await store.getProjectFiles(project.id)).filter((file) => !isSensitivePath(file.path));
    const checks: Array<Record<string, unknown>> = [];
    if (files.length > 0 && files.length <= 80) {
      const artifact = validateStaticArtifact(files.map((file) => ({ path: file.path, content: file.content })));
      checks.push({ name: "artifact_validation", ok: artifact.ok, detail: artifact.ok ? "Artifact/manifest validation passed." : artifact.issues.slice(0, 3).join("; ") });
    } else {
      checks.push({ name: "artifact_validation", ok: true, skipped: true, detail: "Artifact validator skipped for empty or very large workspace." });
    }
    const pkgFile = files.find((file) => file.path === "package.json");
    let scripts: Record<string, string> = {};
    if (pkgFile) {
      try {
        const parsed = JSON.parse(pkgFile.content) as Record<string, unknown>;
        const rawScripts = parsed.scripts;
        if (rawScripts && typeof rawScripts === "object" && !Array.isArray(rawScripts)) {
          for (const [key, value] of Object.entries(rawScripts as Record<string, unknown>)) if (typeof value === "string") scripts[key] = value;
        }
      } catch {
        checks.push({ name: "package_manifest", ok: false, detail: "package.json is not valid JSON." });
      }
    }
    const verificationCalls: HarnessToolCallRequest[] = [];
    if (scripts.typecheck || scripts["check-types"]) verificationCalls.push({ tool: "diagnostics_typecheck", args: { timeoutMs: 90_000 } });
    if (scripts.test) verificationCalls.push({ tool: "diagnostics_run_tests", args: { timeoutMs: 90_000 } });
    if (scripts.build) verificationCalls.push({ tool: "diagnostics_build", args: { timeoutMs: 100_000 } });
    if (verificationCalls.length > 0 && controller.signal.aborted) throw new AppError("STUDIO_CANCELLED", "Harness run was cancelled.", 409);
    for (const call of verificationCalls) {
      await emitRunEvent(auth.orgId, project.id, runId, call.tool.includes("test") ? "agent.test.started" : "agent.build.started", { tool: call.tool });
      const processed = await processToolCalls([call], new Set());
      if (processed.paused) continue;
      const outcome = processed.results[0];
      checks.push({ name: call.tool, ok: outcome?.ok === true, detail: outcome?.summary ?? "Verification tool produced no result." });
      await emitRunEvent(auth.orgId, project.id, runId, call.tool.includes("test") ? "agent.test.completed" : "agent.build.completed", { tool: call.tool, ok: outcome?.ok === true, summary: outcome?.summary ?? "" });
    }
    if (verificationCalls.length === 0) {
      checks.push({ name: "manifest_and_artifact_integrity", ok: checks.every((check) => check.ok !== false), detail: "No package test/build/typecheck scripts configured; validated artifact and manifest integrity." });
    }
    const ok = checks.every((check) => check.ok !== false);
    const failedChecks = checks.filter((check) => check.ok === false);
    const detail = ok ? `${checks.length} verification check(s) passed.` : failedChecks.map((check) => `${String(check.name)}: ${String(check.detail)}`).join("; ").slice(0, 1200);
    let changedContents: Array<{ path: string; before: string | null; after: string | null; summary?: string }> = [];
    for (const path of Array.from(changedPaths).slice(0, 20)) {
      const current = files.find((file) => file.path === path);
      let before: string | null = null;
      try {
        const versions = await store.listFileVersions(project.id, path);
        const previous = versions.find((version) => version.content !== (current?.content ?? null));
        before = previous?.content ?? null;
      } catch {
        before = null;
      }
      changedContents.push({ path, before, after: current?.content ?? null, summary: `Changed by harness run ${runId}` });
    }
    const ledger = await recordRequirementLedger({
      auth,
      projectId: project.id,
      runId,
      prompt,
      evidence: {
        status: ok ? "succeeded" : "failed",
        verificationOk: ok,
        buildOk: checks.some((check) => String(check.name).includes("build") || String(check.name) === "artifact_validation") ? checks.filter((check) => String(check.name).includes("build") || String(check.name) === "artifact_validation").every((check) => check.ok !== false) : null,
        previewOk: null,
        testsOk: checks.some((check) => String(check.name).includes("test")) ? checks.filter((check) => String(check.name).includes("test")).every((check) => check.ok !== false) : null,
        failureReason: ok ? null : detail,
        changedPaths: Array.from(changedPaths),
        changedContents,
        summary: modelSummary,
      },
    }).catch(() => []);
    const summary = summarizeRequirementLedger(ledger);
    const requirementView = ledger.map((requirement) => ({ index: requirement.requirementIndex, description: requirement.description, status: requirement.verificationStatus, passed: requirement.passed, detail: requirement.verificationDetail, targetFiles: requirement.targetFiles }));
    await updateRun({
      requirements: requirementView.length > 0 ? requirementView : run.requirements,
      metadata: { ...asRecord(run.metadata), limits, changedPaths: Array.from(changedPaths), repairAttempts, verification: { ok, detail, checks, requirementSummary: summary } },
    });
    for (const requirement of requirementView) {
      await emitRunEvent(auth.orgId, project.id, runId, "agent.requirement.verified", { index: requirement.index, passed: requirement.passed, status: requirement.status, description: requirement.description.slice(0, 160) });
    }
    return { ok, detail, checks, requirementSummary: summary };
  };

  try {
    await updateRun({ started_at: run.started_at ?? nowIso() });
    await emitRunEvent(auth.orgId, project.id, runId, "agent.run.initializing", { workspaceRoot: "harness-workspace" });
    await materializeWorkspace(auth, project.id);
    await emitRunEvent(auth.orgId, project.id, runId, "agent.analysis.started", { turn: turnCount + 1 });
    if (!run.checkpoint_id) {
      try {
        const checkpoint = await createCheckpoint({ auth, projectId: project.id, label: "harness-baseline", runId, metadata: { source: "harness", automatic: true } });
        await updateRun({ checkpoint_id: checkpoint.id });
      } catch {
        // baseline checkpoint is best effort
      }
    }
    await emitRunEvent(auth.orgId, project.id, runId, "agent.analysis.completed", { filesChecked: (await store.getProjectFiles(project.id)).length });

    // Resume approved / pending tool calls before asking the model for another turn.
    if (pendingResumeCalls && pendingResumeCalls.length > 0) {
      if (permissionMode === "plan") {
        // Cannot happen in plan mode (destructive tools are not requested), but stay safe.
        pendingResumeCalls = null;
      } else {
        await setState("EXECUTING", { resumedCalls: pendingResumeCalls.length });
        const processed = await processToolCalls(pendingResumeCalls, approvedIds);
        pendingResumeCalls = null;
        if (processed.paused) return getHarnessRunView(auth, runId);
        if (processed.budgetExceeded) return finalize("PARTIALLY_COMPLETED", "Tool execution budget was reached during resumed operations.");
      }
    }

    let loopGuard = 0;
    while (loopGuard < limits.maxTurns * 3 + 6) {
      loopGuard += 1;
      if (controller.signal.aborted) throw new AppError("STUDIO_CANCELLED", "Harness run was cancelled.", 409);
      const latestState = await currentState();
      if (latestState === "CANCELLED") {
        return finalize("CANCELLED", "Run was cancelled.", "Cancelled by user.");
      }
      if (latestState === "PAUSED") {
        return getHarnessRunView(auth, runId);
      }
      if (latestState === "AWAITING_APPROVAL") {
        return getHarnessRunView(auth, runId);
      }
      if (Date.now() - startedAtMs > limits.maxDurationMs) {
        return finalize("PARTIALLY_COMPLETED", "Execution time budget was exhausted before all work could be verified.", "Execution time budget exhausted.");
      }
      if (turnCount >= limits.maxTurns) {
        return finalize("PARTIALLY_COMPLETED", `Model turn budget (${limits.maxTurns}) was reached.`, "Turn budget exhausted.");
      }
      const memory = await buildHarnessMemoryContext({ auth, projectId: project.id }).catch(() => ({ memoryEntries: [], contextText: "" }));
      const history = compactHarnessHistory(messages, 60);
      await setState(turnCount === 0 ? "PLANNING" : "EXECUTING", { turn: turnCount + 1 });
      const catalog = (await import("./registry")).harnessToolCatalog();
      await emitRunEvent(auth.orgId, project.id, runId, "agent.plan.created", { turn: turnCount + 1, toolCatalogSize: catalog.length });
      let output;
      try {
        output = await model.nextTurn({
          runId,
          prompt,
          objective: String(run.objective ?? prompt),
          contextText: memory.contextText,
          toolCatalog: catalog,
          history,
          turn: turnCount + 1,
          maxTurns: limits.maxTurns,
          memory: memory.memoryEntries,
        });
      } catch (error) {
        if (error instanceof AppError && (error.code === "STUDIO_CANCELLED" || error.code === "RATE_LIMITED")) throw error;
        // One bounded retry for transient model failure; side effects from earlier turns remain persisted.
        await emitRunEvent(auth.orgId, project.id, runId, "agent.model.retry", { turn: turnCount + 1, error: error instanceof Error ? error.message.slice(0, 200) : "model failure" });
        try {
          output = await model.nextTurn({
            runId,
            prompt,
            objective: String(run.objective ?? prompt),
            contextText: memory.contextText,
            toolCatalog: catalog,
            history: compactHarnessHistory(messages, 60),
            turn: turnCount + 1,
            maxTurns: limits.maxTurns,
            memory: memory.memoryEntries,
          });
        } catch (retryError) {
          const message = retryError instanceof Error ? retryError.message : "Model failed to respond after retry.";
          return finalize("FAILED", `Model turn failed: ${message.slice(0, 300)}`, message);
        }
      }
      turnCount += 1;
      tokenInput += Math.max(0, Math.trunc(Number(output.tokenInput ?? 0)));
      tokenOutput += Math.max(0, Math.trunc(Number(output.tokenOutput ?? 0)));
      costEstimate += Number.isFinite(Number(output.costEstimate)) ? Math.max(0, Number(output.costEstimate)) : 0;
      const calls: HarnessToolCallRequest[] = (output.toolCalls ?? []).map((call) => ({
        ...(call.id ? { id: call.id } : {}),
        tool: String(call.tool ?? ""),
        args: call.args && typeof call.args === "object" && !Array.isArray(call.args) ? call.args : {},
      }));
      const assistantMessage: Record<string, unknown> = {
        role: "assistant",
        content: redactSecrets(String(output.thought ?? output.summary ?? "")).text.slice(0, 1_500),
        toolCalls: calls.map((call) => ({ id: call.id ?? null, tool: call.tool, argsSummary: summarizeToolArgs(call.args) })),
        final: output.final === true,
        turn: turnCount,
      };
      messages.push(assistantMessage);
      const planSteps = Array.isArray(asRecord(run.plan).steps) ? (asRecord(run.plan).steps as unknown[]) : [];
      const newPlan = {
        steps: [...planSteps, { turn: turnCount, model: model.name, summary: String(output.summary ?? output.thought ?? "").slice(0, 300), tools: calls.map((call) => call.tool), final: output.final === true }].slice(-40),
        model: model.name,
        updatedAt: nowIso(),
      };
      const nextRequirements = Array.isArray(output.requirements) && output.requirements.length > 0 && turnCount === 1 ? output.requirements.map((description, index) => ({ index, description: String(description).slice(0, 500), status: "pending", passed: false })) : run.requirements;
      const stateBeforePersist = await currentState();
      if (stateBeforePersist === "CANCELLED") {
        return finalize("CANCELLED", "Run was cancelled.", "Cancelled by user.");
      }
      // Pause is honored at the next safe turn boundary (after in-flight tool call batch completes).
      await updateRun({
        ...(stateBeforePersist === "PAUSED" ? {} : { state: output.toolCalls.length > 0 ? "EXECUTING" : "VERIFYING" }),
        plan: newPlan,
        requirements: nextRequirements,
        messages: compactHarnessHistory(messages, 200),
        turn_count: turnCount,
        token_input: tokenInput,
        token_output: tokenOutput,
        cost_estimate: costEstimate,
      });

      if (calls.length > 0) {
        await emitRunEvent(auth.orgId, project.id, runId, "agent.plan.created", { turn: turnCount, tools: calls.map((call) => call.tool), requirements: Array.isArray(nextRequirements) ? nextRequirements.length : 0 });
        const processed = await processToolCalls(calls, new Set());
        if (processed.paused) return getHarnessRunView(auth, runId);
        if (processed.budgetExceeded) return finalize("PARTIALLY_COMPLETED", "Tool call budget was exhausted.", "Tool budget exhausted.");
      }

      const finalRequested = output.final === true || calls.length === 0;
      if (!finalRequested) {
        if ((await currentState()) === "PAUSED") return getHarnessRunView(auth, runId);
        continue;
      }
      if ((await currentState()) === "PAUSED") return getHarnessRunView(auth, runId);

      // Verification gate: never report completion without real verification evidence.
      await setState("VERIFYING", { turn: turnCount });
      const verification = await verifyAndRecord(String(output.finalSummary ?? output.summary ?? "Run finished."));
      if (verification.ok) {
        const summary = String(output.finalSummary ?? output.summary ?? `Completed ${turnCount} turn(s) with ${toolCallCount} tool call(s).`).slice(0, 2000);
        const reqSummary = verification.requirementSummary;
        if (reqSummary.total > 0 && !reqSummary.allPassed) {
          const honestDetail = `Requirement verification: ${reqSummary.passed}/${reqSummary.total} passed, ${reqSummary.failed} failed, ${reqSummary.notVerified} not verified.`;
          if (reqSummary.passed === 0 && reqSummary.failed > 0) {
            return finalize("FAILED", `${summary} ${honestDetail}`, honestDetail);
          }
          return finalize("PARTIALLY_COMPLETED", `${summary} ${honestDetail}`);
        }
        return finalize("COMPLETED", summary);
      }
      if (changedPaths.size === 0 && toolCallCount === 0) {
        return finalize("FAILED", "No tool actions were executed and no verification evidence was produced.", verification.detail);
      }
      if (repairAttempts >= limits.maxRepairAttempts) {
        return finalize("PARTIALLY_COMPLETED", `Verification failed after ${repairAttempts} repair attempt(s): ${verification.detail}`, verification.detail);
      }
      repairAttempts += 1;
      await setState("REPAIRING", { repairAttempt: repairAttempts, failure: verification.detail.slice(0, 400) });
      await emitRunEvent(auth.orgId, project.id, runId, "agent.repair.started", { attempt: repairAttempts, detail: verification.detail.slice(0, 400) });
      messages.push({ role: "system", content: `VERIFICATION FAILED (repair attempt ${repairAttempts}/${limits.maxRepairAttempts}): ${verification.detail.slice(0, 1200)}. Inspect the error, fix the source using tools, and re-run verification.` });
      await updateRun({ messages: compactHarnessHistory(messages, 200), metadata: { ...asRecord(run.metadata), limits, changedPaths: Array.from(changedPaths), repairAttempts } });
      // Force another model turn after repair feedback.
      if (turnCount >= limits.maxTurns) return finalize("PARTIALLY_COMPLETED", `Verification failed and the turn budget was exhausted: ${verification.detail}`, verification.detail);
    }
    return finalize("PARTIALLY_COMPLETED", "Execution loop limit reached before completion.", "Loop limit reached.");
  } catch (error) {
    if (controller.signal.aborted || (error instanceof AppError && (error.code === "STUDIO_CANCELLED" || error.code === "AGENT_FAILED"))) {
      const message = error instanceof Error ? error.message : "Run cancelled.";
      const fresh = await store.getOne<Record<string, unknown>>("agent_harness_runs", { id: runId });
      const wasCancelled = controller.signal.aborted || String(fresh?.state ?? "") === "CANCELLED" || /cancelled/i.test(message);
      return finalize(wasCancelled ? "CANCELLED" : "FAILED", wasCancelled ? "Run was cancelled." : message.slice(0, 400), message.slice(0, 1000));
    }
    const message = error instanceof Error ? error.message : "Harness execution failed.";
    return finalize("FAILED", `Harness execution failed: ${message.slice(0, 300)}`, message.slice(0, 1500));
  } finally {
    activeControllers.delete(runId);
    await closeBrowserForRun(runId).catch(() => undefined);
    if (linkedAbort && options.signal) options.signal.removeEventListener("abort", linkedAbort);
    await releaseWorkspaceLock({ auth, projectId: project.id, lockId: lock.id }).catch(() => undefined);
  }
}

export async function startHarnessRun(input: Parameters<typeof createHarnessRun>[0] & { model?: HarnessModelAdapter; resumeCalls?: HarnessToolCallRequest[]; approvedCallIds?: string[] }): Promise<Record<string, unknown>> {
  const created = await createHarnessRun(input);
  const runId = String(created.id);
  return executeHarnessRun(runId, input.auth, {
    ...(input.model ? { model: input.model } : {}),
    ...(input.resumeCalls ? { resumeCalls: input.resumeCalls } : {}),
    ...(input.approvedCallIds ? { approvedCallIds: input.approvedCallIds } : {}),
  });
}

export async function cancelHarnessRun(auth: AuthContext, runId: string): Promise<Record<string, unknown>> {
  const { run, project } = await loadOwnedRun(auth, runId);
  const state = String(run.state ?? "");
  if (TERMINAL_STATES.includes(state as HarnessRunState)) return getHarnessRunView(auth, runId);
  const now = nowIso();
  await getStore().updateRows("agent_harness_runs", { id: runId }, { state: "CANCELLED", cancelled_at: now, finished_at: now, summary: "Run was cancelled.", error: "Cancelled by user.", updated_at: now });
  await getStore().updateRows("agent_harness_approvals", { run_id: runId, status: "pending" }, { status: "cancelled", decided_at: now, updated_at: now });
  activeControllers.get(runId)?.abort();
  await emitRunEvent(auth.orgId, project.id, runId, "agent.run.cancelled", { state: "CANCELLED", by: auth.userId });
  return getHarnessRunView(auth, runId);
}

export async function pauseHarnessRun(auth: AuthContext, runId: string): Promise<Record<string, unknown>> {
  const { run, project } = await loadOwnedRun(auth, runId);
  const state = String(run.state ?? "");
  if (TERMINAL_STATES.includes(state as HarnessRunState) || state === "AWAITING_APPROVAL") return getHarnessRunView(auth, runId);
  await getStore().updateRows("agent_harness_runs", { id: runId }, { state: "PAUSED", updated_at: nowIso() });
  await emitRunEvent(auth.orgId, project.id, runId, "agent.run.state.paused", { state: "PAUSED" });
  return getHarnessRunView(auth, runId);
}

export async function resumeHarnessRun(auth: AuthContext, runId: string, model?: HarnessModelAdapter): Promise<Record<string, unknown>> {
  const { run } = await loadOwnedRun(auth, runId);
  if (String(run.state ?? "") !== "PAUSED") throw new AppError("CONFLICT", "Only paused harness runs can be resumed directly.", 409);
  await getStore().updateRows("agent_harness_runs", { id: runId }, { state: "PLANNING", updated_at: nowIso() });
  await emitRunEvent(auth.orgId, String(run.project_id), runId, "agent.run.resumed", { resumedBy: auth.userId });
  return executeHarnessRun(runId, auth, { ...(model ? { model } : {}) });
}

export async function decideHarnessApproval(input: {
  auth: AuthContext;
  runId: string;
  approvalId?: string | null;
  toolCallId?: string | null;
  decision: "approved" | "rejected";
  reason?: string | null;
  model?: HarnessModelAdapter;
}): Promise<Record<string, unknown>> {
  const { run, project } = await loadOwnedRun(input.auth, input.runId);
  if (String(run.state ?? "") !== "AWAITING_APPROVAL") throw new AppError("CONFLICT", "This harness run is not awaiting approval.", 409);
  const store = getStore();
  const approvals = await store.list<Record<string, unknown>>("agent_harness_approvals", { run_id: input.runId, status: "pending" }, { limit: 10 });
  const approval = input.approvalId
    ? approvals.find((row) => String(row.id) === input.approvalId)
    : input.toolCallId
      ? approvals.find((row) => String(row.tool_call_id) === input.toolCallId)
      : approvals[0];
  if (!approval) throw new AppError("NOT_FOUND", "No pending approval was found for this run.", 404);
  if (typeof approval.expires_at === "string" && Date.parse(approval.expires_at) <= Date.now()) {
    await store.updateRows("agent_harness_approvals", { id: approval.id }, { status: "expired", decided_at: nowIso(), updated_at: nowIso() });
    throw new AppError("CONFLICT", "This approval request has expired. Retry the action with a new run.", 409);
  }
  const now = nowIso();
  await store.updateRows("agent_harness_approvals", { id: approval.id }, { status: input.decision, decided_by: input.auth.userId, decided_at: now, metadata: { ...asRecord(approval.metadata), decisionReason: input.reason ? String(input.reason).slice(0, 300) : null }, updated_at: now });
  await emitRunEvent(input.auth.orgId, project.id, input.runId, input.decision === "approved" ? "agent.tool.approved" : "agent.tool.rejected", { toolCallId: String(approval.tool_call_id ?? ""), toolId: String(approval.tool_id ?? ""), approvalId: String(approval.id) });
  const pending = asRecord(run.pending_approval);
  const remainingCalls: HarnessToolCallRequest[] = Array.isArray(pending.remainingCalls) ? (pending.remainingCalls as HarnessToolCallRequest[]) : [];
  const currentCallId = String(pending.toolCallId ?? approval.tool_call_id ?? "");
  await store.updateRows("agent_harness_runs", { id: input.runId }, { pending_approval: null, state: "EXECUTING", updated_at: now });
  const messages = asArray(run.messages);
  if (input.decision === "rejected") {
    await store.updateRows("agent_harness_tool_calls", { run_id: input.runId, tool_call_id: currentCallId }, { status: "denied", policy_result: "rejected", result_summary: input.reason ? `Rejected: ${String(input.reason).slice(0, 300)}` : "Rejected by user.", error_code: "APPROVAL_REJECTED", finished_at: now });
    messages.push({ role: "tool", toolCallId: currentCallId, tool: String(approval.tool_id ?? ""), ok: false, errorCode: "APPROVAL_REJECTED", summary: "User rejected this operation.", data: {} });
    // Remaining calls are not auto-executed after a rejection; the model can replan on the next turn.
    for (const [index, call] of remainingCalls.slice(1).entries()) {
      const callId = call.id ?? `call_${randomUUID()}`;
      messages.push({ role: "tool", toolCallId: callId, tool: call.tool, ok: false, errorCode: "APPROVAL_REJECTED", summary: `Skipped because a preceding operation was rejected (${index + 2}).`, data: {} });
    }
    await updateRunSafe(store, input.runId, { messages: compactHarnessHistory(messages, 200) });
    return executeHarnessRun(input.runId, input.auth, { ...(input.model ? { model: input.model } : {}) });
  }
  await store.updateRows("agent_harness_tool_calls", { run_id: input.runId, tool_call_id: currentCallId }, { status: "approved", policy_result: "approved" });
  return executeHarnessRun(input.runId, input.auth, {
    resumeCalls: remainingCalls,
    approvedCallIds: [currentCallId],
    ...(input.model ? { model: input.model } : {}),
  });
}

async function updateRunSafe(store: ReturnType<typeof getStore>, runId: string, patch: Record<string, unknown>): Promise<void> {
  await store.updateRows("agent_harness_runs", { id: runId }, { ...patch, updated_at: nowIso() });
}

export async function getHarnessRunEvents(auth: AuthContext, runId: string, afterSequence = 0): Promise<Array<Record<string, unknown>>> {
  const { run, project } = await loadOwnedRun(auth, runId);
  const rows = await getStore().list<Record<string, unknown>>("agent_harness_events", { run_id: String(run.id), org_id: auth.orgId, project_id: project.id }, { orderBy: "sequence", ascending: true, limit: 500 });
  return rows
    .filter((row) => Number(row.sequence ?? 0) > afterSequence)
    .map((row) => ({ id: String(row.id), sequence: Number(row.sequence ?? 0), type: String(row.event_type ?? ""), payload: asRecord(row.payload), createdAt: row.created_at ?? null }));
}

export function createHarnessEventStream(auth: AuthContext, runId: string, afterSequence = 0, signal?: AbortSignal): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let lastSeq = Math.max(0, Math.trunc(afterSequence));
      let closed = false;
      const send = (event: string, data: unknown, id?: number) => {
        if (closed) return;
        const lines = [`event: ${event}`, ...(typeof id === "number" ? [`id: ${id}`] : []), `data: ${JSON.stringify(data)}`, "", ""];
        try {
          controller.enqueue(encoder.encode(lines.join("\n")));
        } catch {
          closed = true;
        }
      };
      try {
        send("run", { runId, at: nowIso() });
        const streamDeadline = Date.now() + 305_000;
        let poll = 0;
        while (Date.now() < streamDeadline) {
          if (signal?.aborted) break;
          let events: Array<Record<string, unknown>> = [];
          let view: Record<string, unknown> | null = null;
          try {
            events = await getHarnessRunEvents(auth, runId, lastSeq);
            view = await getHarnessRunView(auth, runId);
          } catch {
            send("error", { message: "Harness run not found." });
            break;
          }
          for (const event of events) {
            lastSeq = Math.max(lastSeq, Number(event.sequence ?? 0));
            send("harness.event", event, Number(event.sequence ?? 0));
          }
          if (view && view.terminal === true) {
            send("done", { runId, state: view.state, summary: view.summary }, lastSeq);
            break;
          }
          if (poll % 10 === 0) send("heartbeat", { runId, at: nowIso() });
          poll += 1;
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
        }
        send("done", { runId, state: "stream_closed" }, lastSeq);
      } catch {
        // client disconnected
      } finally {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      }
    },
  });
}

export async function waitForHarnessRun(auth: AuthContext, runId: string, timeoutMs = 120_000): Promise<Record<string, unknown>> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const view = await getHarnessRunView(auth, runId);
    if (view.terminal === true || view.state === "AWAITING_APPROVAL" || view.state === "PAUSED") return view;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 120));
  }
  return getHarnessRunView(auth, runId);
}

export async function launchHarnessRun(input: Parameters<typeof createHarnessRun>[0] & { model?: HarnessModelAdapter }): Promise<Record<string, unknown>> {
  const created = await createHarnessRun(input);
  const runId = String(created.id);
  void executeHarnessRun(runId, input.auth, { ...(input.model ? { model: input.model } : {}) }).catch(() => undefined);
  return created;
}
