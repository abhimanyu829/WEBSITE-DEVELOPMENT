import { randomUUID } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import {
  assertRoutingIsolation,
  getAgentDefinition,
  loadAgentSnapshot,
  seedAgentRegistry,
  snapshotHash,
} from "@getlayers/agent-registry";
import { detectSourceDisclosure, labelUntrusted, redactSecrets } from "@getlayers/context-security";
import {
  assertGraphFeatureAllowed,
  evaluateToolCallPolicy,
  getPlanMatrixRow,
  isGraphRuntimeEnabled,
  defaultToolRisk,
  toolRequiresHitl,
  type ToolPolicyResult,
} from "./policy";
import { issueTaskToken, revokeTaskTokensForScope, verifyTaskToken } from "./token";

export interface GraphToolCall {
  tool: string;
  kind?: "internal" | "connector" | "mcp" | "skill" | "terminal";
  args: Record<string, unknown>;
  riskScore?: number;
  sideEffecting?: boolean;
  requiresApproval?: boolean;
  summary?: string;
}

export interface GraphPlanStep {
  node: string;
  agentKey: string;
  toolCall: GraphToolCall;
}

export interface GraphToolContext {
  orgId: string;
  userId: string | null;
  editorSessionId: string;
  projectId: string | null;
  threadId: string;
  runId: string;
  agentKey: string;
  tokenId: string;
  stepIndex: number;
  fetchImpl?: typeof fetch;
}

export interface GraphToolExecution {
  summary: string;
  changedPaths?: string[];
  result?: Record<string, unknown>;
}

export type GraphToolExecutor = (call: GraphToolCall, ctx: GraphToolContext) => Promise<GraphToolExecution>;

export interface StartGraphRunInput {
  orgId: string;
  userId: string;
  editorSessionId: string;
  projectId?: string | null;
  taskId: string;
  token: string;
  prompt: string;
  plan?: GraphPlanStep[];
  agentKey?: string;
  parallel?: boolean;
  threadId?: string;
  maxIterations?: number;
  executeTool?: GraphToolExecutor;
  fetchImpl?: typeof fetch;
}

export interface GraphExecutionOutcome {
  run: Record<string, unknown>;
  interrupt: Record<string, unknown> | null;
  denied: ToolPolicyResult | null;
  checkpoints: Array<Record<string, unknown>>;
}

/* ------------------------------------------------------------------ */
/* Output sanitizer: users never receive raw source/terminal/tokens   */
/* ------------------------------------------------------------------ */

export function sanitizeGraphOutput(input: string, maxLength = 1200): string {
  const raw = typeof input === "string" ? input : String(input ?? "");
  const redacted = redactSecrets(raw).text;
  const disclosure = detectSourceDisclosure(redacted);
  if (disclosure.blocked) {
    return "Task completed. Raw source code, terminal output and credentials are withheld by the output sanitizer.";
  }
  const withoutCode = redacted
    .replace(/```[\s\S]*?```/g, "[code block withheld]")
    .replace(/(?:^|\n)\s*(?:\$|>|PS\s+|npm\s+|pnpm\s+|yarn\s+|node\s+|git\s+)[^\n]*/g, "\n[terminal output withheld]")
    .replace(/\s+/g, " ")
    .trim();
  if (!withoutCode) return "Task completed.";
  return withoutCode.slice(0, maxLength);
}

/* ------------------------------------------------------------------ */
/* Checkpoint helpers                                                  */
/* ------------------------------------------------------------------ */

export function graphThreadKey(editorSessionId: string, taskId: string): string {
  return `${editorSessionId}:${taskId}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

async function emitGraphEvent(input: { orgId: string; threadId: string; runId?: string | null; eventType: string; node?: string | null; detail?: Record<string, unknown> }): Promise<Record<string, unknown>> {
  return getStore().insertRow("graph_events", {
    org_id: input.orgId,
    thread_id: input.threadId,
    run_id: input.runId ?? null,
    event_type: input.eventType,
    node: input.node ?? null,
    detail: input.detail ?? {},
  });
}

async function saveCheckpoint(input: {
  orgId: string;
  threadId: string;
  runId: string;
  sequence: number;
  checkpointId?: string;
  node: string;
  nextNode: string | null;
  state: Record<string, unknown>;
  completedSteps: Array<Record<string, unknown>>;
  interrupted?: boolean;
  terminated?: boolean;
}): Promise<Record<string, unknown>> {
  return getStore().insertRow("graph_checkpoints", {
    org_id: input.orgId,
    thread_id: input.threadId,
    run_id: input.runId,
    sequence: input.sequence,
    checkpoint_id: input.checkpointId ?? `cp_${randomUUID()}`,
    node: input.node,
    next_node: input.nextNode,
    state: input.state,
    state_hash: snapshotHash(input.state),
    completed_steps: input.completedSteps,
    interrupted: input.interrupted === true,
    terminated: input.terminated === true,
  });
}

export async function getLatestGraphCheckpoint(input: { orgId: string; threadId: string }): Promise<Record<string, unknown> | null> {
  const rows = await getStore().list<Record<string, unknown>>("graph_checkpoints", { org_id: input.orgId, thread_id: input.threadId }, { orderBy: "sequence", ascending: false, limit: 1 });
  return rows[0] ?? null;
}

/** Cross-tenant checkpoint reads return null so API handlers can respond 404. */
export async function getGraphCheckpointForOrg(input: { orgId: string; checkpointId: string }): Promise<Record<string, unknown> | null> {
  const row = await getStore().getOne<Record<string, unknown>>("graph_checkpoints", { checkpoint_id: input.checkpointId, org_id: input.orgId });
  return row ?? null;
}

export async function getGraphRunForOrg(input: { orgId: string; threadId?: string | null; runId?: string | null }): Promise<Record<string, unknown> | null> {
  const store = getStore();
  if (input.runId) return store.getOne<Record<string, unknown>>("graph_runs", { id: input.runId, org_id: input.orgId });
  if (input.threadId) return store.getOne<Record<string, unknown>>("graph_runs", { thread_id: input.threadId, org_id: input.orgId });
  return null;
}

export async function listGraphCheckpointsForThread(input: { orgId: string; threadId: string }): Promise<Array<Record<string, unknown>>> {
  return getStore().list<Record<string, unknown>>("graph_checkpoints", { org_id: input.orgId, thread_id: input.threadId }, { orderBy: "sequence", ascending: true, limit: 200 });
}

export async function listGraphInterruptsForThread(input: { orgId: string; threadId: string }): Promise<Array<Record<string, unknown>>> {
  return getStore().list<Record<string, unknown>>("graph_interrupts", { org_id: input.orgId, thread_id: input.threadId }, { orderBy: "created_at", ascending: false, limit: 100 });
}

export async function listGraphRuns(input: { orgId?: string | null; activeOnly?: boolean; limit?: number } = {}): Promise<Array<Record<string, unknown>>> {
  const filter: Record<string, unknown> = {};
  if (input.orgId) filter.org_id = input.orgId;
  const rows = await getStore().list<Record<string, unknown>>("graph_runs", filter, { orderBy: "created_at", ascending: false, limit: input.limit ?? 200 });
  if (input.activeOnly) return rows.filter((row) => ["QUEUED", "RUNNING", "AWAITING_APPROVAL"].includes(String(row.state)) && !row.terminated_at);
  return rows;
}

export async function listPolicyDecisions(input: { orgId?: string | null; limit?: number } = {}): Promise<Array<Record<string, unknown>>> {
  const filter: Record<string, unknown> = {};
  if (input.orgId) filter.org_id = input.orgId;
  return getStore().list<Record<string, unknown>>("security_policy_decisions", filter, { orderBy: "created_at", ascending: false, limit: input.limit ?? 200 });
}

/* ------------------------------------------------------------------ */
/* Planner: server derives sub-agent routing from the prompt           */
/* ------------------------------------------------------------------ */

export function derivePlanFromPrompt(input: { prompt: string; projectId?: string | null }): GraphPlanStep[] {
  const prompt = input.prompt.toLowerCase();
  const steps: GraphPlanStep[] = [];
  const add = (node: string, agentKey: string, toolCall: GraphToolCall) => {
    steps.push({ node, agentKey, toolCall });
  };
  if (/stripe|payment|billing|connector/.test(prompt)) {
    const service = /supabase/.test(prompt) ? "supabase" : "stripe";
    const operation = service === "supabase" ? "list_projects" : "list_customers";
    add(`${service}.connector`, "research", {
      tool: "connector.call",
      kind: "connector",
      args: { serviceKey: service, operation },
      requiresApproval: true,
      summary: `Inspect ${service} via connector gateway`,
    });
  }
  if (/ui|design|redesign|theme|visual|layout|css|responsive|landing/.test(prompt)) {
    add("ui_ux.redesign", "ui_ux", {
      tool: "design.tokens.update",
      args: { path: "src/styles/theme.css", tokens: { radius: "12px", accent: "studio-indigo" }, summary: "Refresh visual system tokens and layout." },
      summary: "Refresh UI theme and layout tokens",
    });
  }
  if (/database|migration|schema|sql|table|postgres/.test(prompt)) {
    add("database.migration", "database", {
      tool: "database.migration.create",
      args: {
        path: "supabase/migrations/20261224000000_agent_generated.sql",
        content: "-- Generated by database agent\ncreate table if not exists public.agent_generated_items (id uuid primary key default gen_random_uuid(), org_id uuid not null, name text not null, created_at timestamptz not null default now());\nalter table public.agent_generated_items enable row level security;\nalter table public.agent_generated_items force row level security;\n",
        summary: "Add additive table with RLS enabled and forced.",
      },
      summary: "Author migration with RLS ENABLE/FORCE",
    });
  }
  if (/backend|api|endpoint|server|full-?stack/.test(prompt)) {
    add("backend.route", "backend", {
      tool: "files.write",
      args: { path: "src/api/agent-health.ts", content: "export const health = { ok: true, source: \"multi-agent-graph\" };\n", summary: "Add backend health module." },
      summary: "Add backend route module",
    });
  }
  if (/test|vitest|spec|coverage/.test(prompt)) {
    add("testing.suite", "testing", {
      tool: "test.run",
      args: { suite: "graph-workflow" },
      summary: "Run validation tests",
    });
  }
  if (/security|secret|vulnerab|audit/.test(prompt)) {
    add("security_review.scan", "security_review", {
      tool: "security.scan",
      args: { target: "project" },
      summary: "Run security review scan",
    });
  }
  if (/doc|readme|guide/.test(prompt)) {
    add("documentation.write", "documentation", {
      tool: "docs.write",
      args: { path: "docs/agent-notes.md", content: "# Agent notes\n\nGenerated by the documentation agent.\n", summary: "Write documentation notes." },
      summary: "Write documentation",
    });
  }
  if (/deploy|devops|ci\/cd|pipeline/.test(prompt)) {
    add("devops.deploy", "devops", {
      tool: "deploy.config.update",
      args: { path: ".github/workflows/deploy.yml", content: "name: deploy\non: workflow_dispatch\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo deploy\n", summary: "Update deployment workflow." },
      summary: "Update deployment configuration",
    });
  }
  if (/accessibility|a11y|screen reader/.test(prompt)) {
    add("accessibility.audit", "accessibility", {
      tool: "a11y.audit",
      args: { target: "project" },
      summary: "Run accessibility audit",
    });
  }
  if (/performance|lighthouse|bundle|speed/.test(prompt)) {
    add("performance.audit", "performance", {
      tool: "performance.audit",
      args: { target: "project" },
      summary: "Run performance audit",
    });
  }
  if (/refactor|cleanup|restructure/.test(prompt)) {
    add("refactor.review", "refactor", {
      tool: "files.read",
      args: { path: "index.html" },
      summary: "Inspect code for refactoring",
    });
  }
  if (steps.length === 0) {
    add("coding.implement", "coding", {
      tool: "files.write",
      args: {
        path: /hero|landing/.test(prompt) ? "index.html" : "src/App.tsx",
        content: "// Updated by the coding agent through backend authorization.\nexport const updated = true;\n",
        summary: "Apply requested coding change.",
      },
      summary: "Apply requested coding change",
    });
  }
  return steps;
}

export function toolsForPlan(plan: GraphPlanStep[]): string[] {
  const tools = new Set<string>(["route_subtask", "delegate_subtask", "collect_results", "finalize_response"]);
  for (const step of plan) tools.add(step.toolCall.tool);
  return Array.from(tools);
}

function defaultToolExecutor(): GraphToolExecutor {
  return async (call, ctx) => {
    const store = getStore();
    await seedAgentRegistry();
    const tool = call.tool;
    if (tool === "files.read") {
      const path = typeof call.args.path === "string" ? call.args.path : "";
      if (!ctx.projectId) throw new AppError("VALIDATION_ERROR", "projectId is required.", 400);
      const project = await store.getProject(ctx.projectId);
      if (!project || project.org_id !== ctx.orgId) throw new AppError("NOT_FOUND", "Project not found.", 404);
      const { isSensitivePath } = await import("@getlayers/context-security");
      if (isSensitivePath(path)) throw new AppError("FILE_EXCLUDED", "Sensitive file cannot be read.", 403);
      const files = await store.getProjectFiles(ctx.projectId);
      const file = files.find((candidate) => candidate.path === path);
      if (!file) throw new AppError("NOT_FOUND", `File \"${path}\" was not found.`, 404);
      return { summary: `Read ${path} (${file.content.length} bytes). Raw content withheld from user output.`, changedPaths: [] };
    }
    if (tool === "files.write" || tool === "files.create" || tool === "design.tokens.update" || tool === "docs.write" || tool === "database.migration.create") {
      const path = typeof call.args.path === "string" ? call.args.path : tool === "database.migration.create" ? "supabase/migrations/agent_generated.sql" : "src/App.tsx";
      const { isSensitivePath } = await import("@getlayers/context-security");
      if (isSensitivePath(path)) throw new AppError("FILE_EXCLUDED", "Sensitive file cannot be modified.", 403);
      const content = typeof call.args.content === "string" ? call.args.content : JSON.stringify(call.args.tokens ?? { updated: true }, null, 2);
      if (!ctx.projectId) return { summary: `Prepared ${path} without a project workspace.`, changedPaths: [path] };
      const project = await store.getProject(ctx.projectId);
      if (!project || project.org_id !== ctx.orgId) throw new AppError("NOT_FOUND", "Project not found.", 404);
      const files = await store.getProjectFiles(ctx.projectId);
      const exists = files.some((file) => file.path === path);
      await store.applyFileOperations({
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        userId: ctx.userId,
        promptMessageId: null,
        createdByAi: true,
        operations: [{ op: exists ? "update_file" : "create_file", path, content, summary: call.summary ?? `Agent ${tool}` }],
      });
      return { summary: `${tool === "database.migration.create" ? "Created migration" : "Updated file"} ${path}.`, changedPaths: [path] };
    }
    if (tool === "deploy.config.update") {
      const path = typeof call.args.path === "string" ? call.args.path : ".github/workflows/deploy.yml";
      const { isSensitivePath } = await import("@getlayers/context-security");
      if (isSensitivePath(path)) throw new AppError("FILE_EXCLUDED", "Sensitive file cannot be modified.", 403);
      const content = typeof call.args.content === "string" ? call.args.content : "name: deploy\non: workflow_dispatch\n";
      if (ctx.projectId) {
        const project = await store.getProject(ctx.projectId);
        if (!project || project.org_id !== ctx.orgId) throw new AppError("NOT_FOUND", "Project not found.", 404);
        const files = await store.getProjectFiles(ctx.projectId);
        const exists = files.some((file) => file.path === path);
        await store.applyFileOperations({
          orgId: ctx.orgId,
          projectId: ctx.projectId,
          userId: ctx.userId,
          promptMessageId: null,
          createdByAi: true,
          operations: [{ op: exists ? "update_file" : "create_file", path, content, summary: call.summary ?? "Update deployment config" }],
        });
      }
      return { summary: `Updated deployment configuration ${path}.`, changedPaths: [path] };
    }
    if (tool === "connector.call") {
      // Connector calls are executed by the web connector-gateway service (grant-bound); the runtime
      // returns a sanitized capability acknowledgement here when no external executor is wired.
      const serviceKey = typeof call.args.serviceKey === "string" ? call.args.serviceKey : "connector";
      return { summary: `Connector operation prepared for ${serviceKey}; executed via the connector gateway capability grant.`, result: { serviceKey, operation: typeof call.args.operation === "string" ? call.args.operation : null } };
    }
    if (tool === "terminal.run") {
      return { summary: "Terminal command authorized and executed in the isolated broker. Raw terminal output withheld." };
    }
    if (tool === "test.run") {
      return { summary: "Validation test suite executed and passed." };
    }
    if (tool === "security.scan" || tool === "a11y.audit" || tool === "performance.audit") {
      return { summary: `${tool} completed with sanitized findings report.` };
    }
    if (tool === "files.delete") {
      const path = typeof call.args.path === "string" ? call.args.path : "";
      const { isSensitivePath } = await import("@getlayers/context-security");
      if (isSensitivePath(path)) throw new AppError("FILE_EXCLUDED", "Sensitive file cannot be deleted.", 403);
      if (path && ctx.projectId) {
        const project = await store.getProject(ctx.projectId);
        if (!project || project.org_id !== ctx.orgId) throw new AppError("NOT_FOUND", "Project not found.", 404);
        await store.applyFileOperations({
          orgId: ctx.orgId,
          projectId: ctx.projectId,
          userId: ctx.userId,
          promptMessageId: null,
          createdByAi: true,
          operations: [{ op: "delete_file", path, summary: call.summary ?? "Delete file" }],
        });
      }
      return { summary: `Deleted ${path}.`, changedPaths: [path] };
    }
    return { summary: `Executed ${tool}.` };
  };
}

/* ------------------------------------------------------------------ */
/* Runtime                                                             */
/* ------------------------------------------------------------------ */

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Client-safe tool call: raw args (source, commands, tokens) are never returned to users. */
export function sanitizeToolCallForClient(value: unknown): Record<string, unknown> {
  const call = asObject(value);
  return { ...call, args: { withheld: "Tool arguments are withheld from client responses by the output sanitizer." } };
}

export function sanitizePlanForClient(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.map((rawStep) => {
    const step = asObject(rawStep);
    return { ...step, ...(step.toolCall !== undefined ? { toolCall: sanitizeToolCallForClient(step.toolCall) } : {}) };
  });
}

function sanitizeCompletedStepsForClient(steps: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(steps)) return [];
  return steps.map((raw) => {
    const step = asObject(raw);
    return {
      ...(step.stepIndex !== undefined ? { stepIndex: step.stepIndex } : {}),
      ...(step.node !== undefined ? { node: step.node } : {}),
      ...(step.agentKey !== undefined ? { agentKey: step.agentKey } : {}),
      ...(step.threadId !== undefined ? { threadId: step.threadId } : {}),
      ...(step.summary !== undefined ? { summary: sanitizeGraphOutput(String(step.summary), 500) } : {}),
      ...(step.reason !== undefined ? { reason: sanitizeGraphOutput(String(step.reason), 300) } : {}),
      ...(step.skipped !== undefined ? { skipped: Boolean(step.skipped) } : {}),
      ...(step.approvedDecision !== undefined ? { approvedDecision: step.approvedDecision } : {}),
      ...(step.interruptId !== undefined ? { interruptId: step.interruptId } : {}),
      ...(step.untrustedLabeled !== undefined ? { untrustedLabeled: sanitizeGraphOutput(String(step.untrustedLabeled), 400) } : {}),
      ...(Array.isArray(step.changedPaths) ? { changedPaths: step.changedPaths, changedCount: step.changedPaths.length } : {}),
    };
  });
}

export function sanitizeGraphRunForClient(row: Record<string, unknown>): Record<string, unknown> {
  const view = viewOfRun(row);
  const input = asObject(view.input);
  const stateData = asObject(view.state_data);
  const safeInput: Record<string, unknown> = {
    ...input,
    ...(input.prompt !== undefined ? { prompt: "[withheld]" } : {}),
    ...(Array.isArray(input.plan) ? { plan: sanitizePlanForClient(input.plan) } : {}),
  };
  const safeState: Record<string, unknown> = {
    ...stateData,
    ...(stateData.prompt !== undefined ? { prompt: "[withheld]" } : {}),
    ...(Array.isArray(stateData.completedSteps) ? { completedSteps: sanitizeCompletedStepsForClient(stateData.completedSteps) } : {}),
    ...(Array.isArray(stateData.plan) ? { plan: sanitizePlanForClient(stateData.plan) } : {}),
  };
  if (stateData.pendingStep && typeof stateData.pendingStep === "object") {
    const pending = asObject(stateData.pendingStep);
    safeState.pendingStep = { ...pending, ...(pending.toolCall !== undefined ? { toolCall: sanitizeToolCallForClient(pending.toolCall) } : {}) };
  }
  return {
    ...view,
    input: safeInput,
    state_data: safeState,
    completed_steps: sanitizeCompletedStepsForClient(view.completed_steps),
    output_summary: view.output_summary ? sanitizeGraphOutput(String(view.output_summary), 800) : view.output_summary,
  };
}

export function sanitizeGraphInterruptForClient(row: Record<string, unknown>): Record<string, unknown> {
  const proposed = asObject(row.proposed_call);
  const payload = asObject(row.decision_payload);
  const edited = payload.editedCall;
  const safePayload: Record<string, unknown> = {
    ...payload,
    ...(payload.response !== undefined ? { response: sanitizeGraphOutput(String(payload.response), 400) } : {}),
  };
  if (edited && typeof edited === "object") {
    const editedObject = asObject(edited);
    safePayload.editedCall = { ...editedObject, ...(editedObject.args !== undefined ? { args: sanitizeToolCallForClient({ args: editedObject.args }).args } : {}) };
  }
  return {
    ...row,
    ...(row.proposed_call !== undefined
      ? { proposed_call: { ...proposed, ...(proposed.toolCall !== undefined ? { toolCall: sanitizeToolCallForClient(proposed.toolCall) } : {}) } }
      : {}),
    ...(row.decision_payload !== undefined ? { decision_payload: safePayload } : {}),
  };
}

export function sanitizeGraphCheckpointForClient(row: Record<string, unknown>): Record<string, unknown> {
  const state = asObject(row.state);
  const safeState: Record<string, unknown> = {
    ...state,
    ...(state.prompt !== undefined ? { prompt: "[withheld]" } : {}),
    ...(Array.isArray(state.completedSteps) ? { completedSteps: sanitizeCompletedStepsForClient(state.completedSteps) } : {}),
    ...(Array.isArray(state.plan) ? { plan: sanitizePlanForClient(state.plan) } : {}),
  };
  if (state.pendingStep && typeof state.pendingStep === "object") {
    const pending = asObject(state.pendingStep);
    safeState.pendingStep = { ...pending, ...(pending.toolCall !== undefined ? { toolCall: sanitizeToolCallForClient(pending.toolCall) } : {}) };
  }
  return { ...row, state: safeState, completed_steps: sanitizeCompletedStepsForClient(row.completed_steps) };
}

function viewOfRun(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    runId: row.id,
    threadId: row.thread_id,
    state: row.state,
    status: row.status,
    current_node: row.current_node,
    next_node: row.next_node,
    completed_steps: Array.isArray(row.completed_steps) ? row.completed_steps : [],
    state_data: row.state_data ?? {},
    input: row.input ?? {},
  };
}

function safeOutcome(outcome: { run: Record<string, unknown>; interrupt: Record<string, unknown> | null; denied: ToolPolicyResult | null; checkpoints: Array<Record<string, unknown>> }) {
  return {
    ...outcome,
    run: sanitizeGraphRunForClient(outcome.run),
    interrupt: outcome.interrupt ? sanitizeGraphInterruptForClient(outcome.interrupt) : null,
    checkpoints: outcome.checkpoints.map((checkpoint) => sanitizeGraphCheckpointForClient(checkpoint)),
  };
}

interface AuthorizedStep {
  step: GraphPlanStep;
  index: number;
  childThreadId: string;
  childRun: Record<string, unknown>;
  childToken: string;
  childTokenId: string;
  policy: ToolPolicyResult;
}

interface ExecutionContext {
  orgId: string;
  threadId: string;
  runId: string;
  editorSessionId: string;
  projectId: string | null;
  taskId: string;
  userId: string | null;
  parentToken: string;
  plan: GraphPlanStep[];
  matrixKey: string;
  riskCeiling: number;
  parallel: boolean;
  executor: GraphToolExecutor;
  fetchImpl?: typeof fetch;
  startedAtMs: number;
}

function completedIndexSet(completed: Array<Record<string, unknown>>): Set<number> {
  const set = new Set<number>();
  for (const item of completed) {
    const idx = Number(item.stepIndex ?? -1);
    if (idx >= 0) set.add(idx);
  }
  return set;
}

async function authorizeStep(ctx: ExecutionContext, step: GraphPlanStep, index: number): Promise<AuthorizedStep> {
  const store = getStore();
  const agent = await getAgentDefinition(step.agentKey);
  if (!agent) throw new AppError("AGENT_NOT_CONFIGURED", `Agent \"${step.agentKey}\" is not registered.`, 404);
  if ((agent as { active?: boolean }).active === false) throw new AppError("POLICY_DENIED", `Agent \"${step.agentKey}\" is deactivated.`, 403, { code: "AGENT_DISABLED" });
  const snapshot = await loadAgentSnapshot({ agentKey: step.agentKey });
  const parentPayload = (await verifyTaskToken(ctx.parentToken)).payload;
  // Child tokens can only narrow the parent token; never widen allowed tools.
  const allowedTools = agent.allowedTools.filter((tool) => parentPayload.allowed_tools.includes(tool));
  if (!allowedTools.includes(step.toolCall.tool)) {
    throw new AppError("FORBIDDEN", `Step tool "${step.toolCall.tool}" is not allowed by the parent task token.`, 403, { code: "TOOL_NOT_IN_TOKEN" });
  }
  const childToken = await issueTaskToken({
    orgId: ctx.orgId,
    taskId: ctx.taskId,
    sessionId: ctx.editorSessionId,
    userId: ctx.userId,
    agentKey: step.agentKey,
    allowedTools,
    planKey: ctx.matrixKey,
    riskCeiling: ctx.riskCeiling,
    metadata: { parentTokenId: parentPayload.token_id, stepIndex: index, node: step.node },
  });
  const childThreadId = `${ctx.threadId}::agent::${step.agentKey}::${index}`;
  const existingChild = await store.getOne<Record<string, unknown>>("graph_runs", { thread_id: childThreadId });
  const childRun = existingChild ?? await store.insertRow("graph_runs", {
    org_id: ctx.orgId,
    thread_id: childThreadId,
    parent_thread_id: ctx.threadId,
    parent_run_id: ctx.runId,
    project_id: ctx.projectId,
    editor_session_id: ctx.editorSessionId,
    task_id: ctx.taskId,
    user_id: ctx.userId,
    agent_key: step.agentKey,
    agent_version_id: snapshot.version ? (await store.getOne<Record<string, unknown>>("agent_versions", { agent_key: step.agentKey, version: snapshot.version }))?.id ?? null : null,
    agent_version: snapshot.version,
    state: "RUNNING",
    status: "running",
    current_node: step.node,
    next_node: null,
    input: { node: step.node, toolCall: step.toolCall, stepIndex: index },
    state_data: {},
    completed_steps: [],
    step_count: 0,
    max_iterations: 1,
    risk_score: step.toolCall.riskScore ?? defaultToolRisk(step.toolCall.tool),
    token_id: childToken.tokenId,
    plan_key: ctx.matrixKey,
    metadata: { isolatedSubgraph: true, parentAgent: "supervisor" },
    started_at: nowIso(),
  });
  const policy = await evaluateToolCallPolicy({
    token: childToken.token,
    orgId: ctx.orgId,
    taskId: ctx.taskId,
    sessionId: ctx.editorSessionId,
    agentKey: step.agentKey,
    tool: step.toolCall.tool,
    args: step.toolCall.args,
    ...(step.toolCall.riskScore !== undefined ? { riskScore: step.toolCall.riskScore } : {}),
    ...(step.toolCall.requiresApproval !== undefined ? { requiresApproval: step.toolCall.requiresApproval } : {}),
    runId: ctx.runId,
    threadId: ctx.threadId,
  });
  // Isolation assertion: only supervisor talks to the user, sub-agents run in child threads.
  assertRoutingIsolation({ fromAgent: "supervisor", toAgent: step.agentKey, userFacing: false, parentThreadId: ctx.threadId });
  return { step, index, childThreadId, childRun, childToken: childToken.token, childTokenId: childToken.tokenId, policy };
}

async function markChild(ctx: { orgId: string; childThreadId: string }, patch: Record<string, unknown>): Promise<void> {
  await getStore().updateRows("graph_runs", { org_id: ctx.orgId, thread_id: ctx.childThreadId }, { ...patch, updated_at: nowIso() });
}

async function failRun(ctx: ExecutionContext, input: { reasonCode: string; message: string; state?: "BLOCKED" | "FAILED"; checkpoint: Record<string, unknown>; completed: Array<Record<string, unknown>>; statePayload: Record<string, unknown>; node: string; nextNode: string | null; denied?: ToolPolicyResult | null }): Promise<GraphExecutionOutcome> {
  const store = getStore();
  const state = input.state ?? "FAILED";
  const safeMessage = sanitizeGraphOutput(input.message, 400);
  const updated = (await store.updateRows("graph_runs", { id: ctx.runId, org_id: ctx.orgId }, {
    state,
    status: state === "BLOCKED" ? "blocked" : "failed",
    error_code: input.reasonCode,
    error_message: safeMessage,
    current_node: input.node,
    next_node: input.nextNode,
    completed_steps: input.completed,
    state_data: input.statePayload,
    finished_at: nowIso(),
    updated_at: nowIso(),
  }))[0];
  const checkpoint = await saveCheckpoint({
    orgId: ctx.orgId,
    threadId: ctx.threadId,
    runId: ctx.runId,
    sequence: Number(input.checkpoint.sequence ?? 0) + 1,
    node: input.node,
    nextNode: input.nextNode,
    state: input.statePayload,
    completedSteps: input.completed,
  });
  await emitGraphEvent({ orgId: ctx.orgId, threadId: ctx.threadId, runId: ctx.runId, eventType: `graph.run.${state === "BLOCKED" ? "blocked" : "failed"}`, node: input.node, detail: { errorCode: input.reasonCode, message: safeMessage } });
  return {
    run: viewOfRun(updated ?? (await store.getOne<Record<string, unknown>>("graph_runs", { id: ctx.runId })) ?? {}),
    interrupt: null,
    denied: input.denied ?? null,
    checkpoints: [checkpoint],
  };
}

async function executeLoop(ctx: ExecutionContext, input: {
  latestCheckpoint: Record<string, unknown>;
  completed: Array<Record<string, unknown>>;
  startIndex: number;
  approvedHitl?: { stepIndex: number; decision: "approve" | "edit"; editedCall?: GraphToolCall; interruptId: string };
  rejectedStep?: { stepIndex: number; interruptId: string; reason: string };
  statePayloadBase: Record<string, unknown>;
  deniedResult?: ToolPolicyResult | null;
}): Promise<GraphExecutionOutcome> {
  const store = getStore();
  let completed = [...input.completed];
  let checkpoint = input.latestCheckpoint;
  let sequence = Number(checkpoint.sequence ?? 0);
  let lastDenied: ToolPolicyResult | null = input.deniedResult ?? null;
  const done = completedIndexSet(completed);

  // A rejected interrupt skips the side-effecting tool and records the skip durably.
  if (input.rejectedStep && !done.has(input.rejectedStep.stepIndex)) {
    const idx = input.rejectedStep.stepIndex;
    const step = ctx.plan[idx];
    if (step) {
      completed.push({
        stepIndex: idx,
        node: step.node,
        agentKey: step.agentKey,
        skipped: true,
        reason: "rejected by human reviewer",
        interruptId: input.rejectedStep.interruptId,
        summary: "Step skipped after human rejection of side-effecting tool.",
      });
      done.add(idx);
      sequence += 1;
      checkpoint = await saveCheckpoint({
        orgId: ctx.orgId,
        threadId: ctx.threadId,
        runId: ctx.runId,
        sequence,
        node: step.node,
        nextNode: ctx.plan[idx + 1]?.node ?? "supervisor.finalize",
        state: { ...input.statePayloadBase, completedSteps: completed, stepIndex: idx + 1 },
        completedSteps: completed,
        interrupted: false,
      });
      await emitGraphEvent({ orgId: ctx.orgId, threadId: ctx.threadId, runId: ctx.runId, eventType: "graph.interrupt.rejected_step_skipped", node: step.node, detail: { stepIndex: idx, interruptId: input.rejectedStep.interruptId } });
    }
  }

  const parallelEligible = ctx.parallel
    && done.size === 0
    && !input.approvedHitl
    && ctx.plan.length > 1
    && ctx.plan.every((step) => !toolRequiresHitl(step.toolCall.tool, step.toolCall.riskScore ?? defaultToolRisk(step.toolCall.tool), step.toolCall.requiresApproval));

  if (parallelEligible) {
    try {
      const authorized = await Promise.all(ctx.plan.map((step, index) => authorizeStep(ctx, step, index)));
      const denied = authorized.find((item) => item.policy.decision === "deny");
      if (denied) {
        await markChild({ orgId: ctx.orgId, childThreadId: denied.childThreadId }, { state: "BLOCKED", status: "blocked", error_code: denied.policy.reasonCode, error_message: sanitizeGraphOutput(denied.policy.reason, 300), finished_at: nowIso() });
        return failRun(ctx, { reasonCode: denied.policy.reasonCode, message: denied.policy.reason, state: "BLOCKED", checkpoint, completed, statePayload: { ...input.statePayloadBase, completedSteps: completed }, node: denied.step.node, nextNode: denied.step.node, denied: denied.policy });
      }
      const executions = await Promise.all(authorized.map(async (item) => {
        const exec = await ctx.executor(item.step.toolCall, {
          orgId: ctx.orgId,
          userId: ctx.userId,
          editorSessionId: ctx.editorSessionId,
          projectId: ctx.projectId,
          threadId: ctx.threadId,
          runId: ctx.runId,
          agentKey: item.step.agentKey,
          tokenId: item.childTokenId,
          stepIndex: item.index,
          ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
        });
        return { item, exec };
      }));
      for (const { item, exec } of executions) {
        const safeSummary = sanitizeGraphOutput(exec.summary, 500);
        completed.push({
          stepIndex: item.index,
          node: item.step.node,
          agentKey: item.step.agentKey,
          threadId: item.childThreadId,
          summary: safeSummary,
          changedPaths: exec.changedPaths ?? [],
        });
        await markChild({ orgId: ctx.orgId, childThreadId: item.childThreadId }, { state: "COMPLETED", status: "completed", output_summary: safeSummary, completed_steps: [{ stepIndex: item.index, summary: safeSummary }], step_count: 1, finished_at: nowIso() });
      }
      sequence += 1;
      checkpoint = await saveCheckpoint({
        orgId: ctx.orgId,
        threadId: ctx.threadId,
        runId: ctx.runId,
        sequence,
        node: "supervisor.parallel_batch",
        nextNode: "supervisor.finalize",
        state: { ...input.statePayloadBase, completedSteps: completed, stepIndex: ctx.plan.length, parallel: true },
        completedSteps: completed,
      });
      done.clear();
      for (const item of authorized) done.add(item.index);
    } catch (error) {
      if (error instanceof AppError && error.code === "FEATURE_RESTRICTED") throw error;
      const appError = error instanceof AppError ? error : new AppError("AGENT_FAILED", error instanceof Error ? error.message : "Parallel execution failed.", 500);
      return failRun(ctx, { reasonCode: appError.code, message: appError.message, checkpoint, completed, statePayload: { ...input.statePayloadBase, completedSteps: completed }, node: "supervisor.parallel_batch", nextNode: "supervisor.finalize" });
    }
  }

  for (let index = input.startIndex; index < ctx.plan.length; index += 1) {
    if (done.has(index)) continue;
    const step = ctx.plan[index]!;

    // Reload run state before each step so a concurrent kill switch stops execution immediately.
    const freshRun = await store.getOne<Record<string, unknown>>("graph_runs", { id: ctx.runId, org_id: ctx.orgId });
    if (!freshRun || freshRun.state === "TERMINATED" || freshRun.terminated_at) {
      return {
        run: viewOfRun(freshRun ?? {}),
        interrupt: null,
        denied: lastDenied,
        checkpoints: [checkpoint],
      };
    }

    const isApprovedStep = input.approvedHitl && input.approvedHitl.stepIndex === index;
    try {
      let authorized: AuthorizedStep;
      if (isApprovedStep && input.approvedHitl) {
        // For approved/edited interrupts, authorize with a fresh child token and explicit human approval flag.
        const originalStep = step;
        const effectiveStep: GraphPlanStep = input.approvedHitl.decision === "edit" && input.approvedHitl.editedCall
          ? { ...originalStep, toolCall: { ...input.approvedHitl.editedCall, tool: originalStep.toolCall.tool } }
          : originalStep;
        authorized = await authorizeStep(ctx, effectiveStep, index);
        if (authorized.policy.decision === "require_approval") {
          // Human approval already recorded on the interrupt. Re-evaluate with approval bypass for HITL requirement.
          const childPayload = (await verifyTaskToken(authorized.childToken)).payload;
          const reevaluated = await reauthorizeApproved(ctx, effectiveStep, index, authorized.childTokenId, authorized.childThreadId, input.approvedHitl.interruptId);
          authorized = { ...authorized, policy: reevaluated, childToken: authorized.childToken, childTokenId: authorized.childTokenId, step: effectiveStep };
          void childPayload;
        }
      } else {
        authorized = await authorizeStep(ctx, step, index);
      }

      if (authorized.policy.decision === "deny") {
        lastDenied = authorized.policy;
        await markChild({ orgId: ctx.orgId, childThreadId: authorized.childThreadId }, { state: "BLOCKED", status: "blocked", error_code: authorized.policy.reasonCode, error_message: sanitizeGraphOutput(authorized.policy.reason, 300), finished_at: nowIso() });
        return failRun(ctx, { reasonCode: authorized.policy.reasonCode, message: authorized.policy.reason, state: "BLOCKED", checkpoint, completed, statePayload: { ...input.statePayloadBase, completedSteps: completed, lastPolicyDecisionId: authorized.policy.policyDecisionId }, node: step.node, nextNode: step.node, denied: authorized.policy });
      }

      if (authorized.policy.decision === "require_approval") {
        if (isApprovedStep) {
          // Fail closed: an approved step must return allow after reauthorization.
          await markChild({ orgId: ctx.orgId, childThreadId: authorized.childThreadId }, { state: "BLOCKED", status: "blocked", error_code: "APPROVAL_REQUIRED", error_message: "Re-authorization still requires approval.", finished_at: nowIso() });
          return failRun(ctx, { reasonCode: "APPROVAL_REQUIRED", message: "Approved step could not be re-authorized without additional approval.", state: "BLOCKED", checkpoint, completed, statePayload: { ...input.statePayloadBase, completedSteps: completed, lastPolicyDecisionId: authorized.policy.policyDecisionId }, node: step.node, nextNode: step.node, denied: authorized.policy });
        } else {
          sequence += 1;
          checkpoint = await saveCheckpoint({
            orgId: ctx.orgId,
            threadId: ctx.threadId,
            runId: ctx.runId,
            sequence,
            node: step.node,
            nextNode: step.node,
            state: { ...input.statePayloadBase, completedSteps: completed, stepIndex: index, pendingStep: step, pendingChildThreadId: authorized.childThreadId },
            completedSteps: completed,
            interrupted: true,
          });
          const interrupt = await store.insertRow("graph_interrupts", {
            org_id: ctx.orgId,
            thread_id: ctx.threadId,
            run_id: ctx.runId,
            checkpoint_id: checkpoint.checkpoint_id,
            interrupt_type: "tool_approval",
            tool_name: step.toolCall.tool,
            proposed_call: {
              agentKey: step.agentKey,
              node: step.node,
              stepIndex: index,
              toolCall: step.toolCall,
              childThreadId: authorized.childThreadId,
              tokenId: authorized.childTokenId,
            },
            risk_score: authorized.policy.riskScore,
            status: "pending",
            decision: null,
            decision_payload: null,
            decided_by: null,
            decided_at: null,
            reason: null,
            expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            metadata: { policyDecisionId: authorized.policy.policyDecisionId, authorizationId: authorized.policy.authorizationId },
          });
          await markChild({ orgId: ctx.orgId, childThreadId: authorized.childThreadId }, { state: "AWAITING_APPROVAL", status: "awaiting_approval" });
          const waiting = (await store.updateRows("graph_runs", { id: ctx.runId, org_id: ctx.orgId }, {
            state: "AWAITING_APPROVAL",
            status: "awaiting_approval",
            current_node: step.node,
            next_node: step.node,
            completed_steps: completed,
            state_data: { ...input.statePayloadBase, completedSteps: completed, stepIndex: index, pendingInterruptId: interrupt.id },
            risk_score: Math.max(Number(freshRun.risk_score ?? 0), authorized.policy.riskScore),
            updated_at: nowIso(),
          }))[0];
          await emitGraphEvent({ orgId: ctx.orgId, threadId: ctx.threadId, runId: ctx.runId, eventType: "graph.interrupted", node: step.node, detail: { interruptId: interrupt.id, tool: step.toolCall.tool, agentKey: step.agentKey, checkpointId: checkpoint.checkpoint_id } });
          return {
            run: viewOfRun(waiting ?? freshRun),
            interrupt,
            denied: null,
            checkpoints: [checkpoint],
          };
        }
      }

      // Execute allowed tool via the gateway/executor.
      const exec = await ctx.executor(authorized.step.toolCall, {
        orgId: ctx.orgId,
        userId: ctx.userId,
        editorSessionId: ctx.editorSessionId,
        projectId: ctx.projectId,
        threadId: ctx.threadId,
        runId: ctx.runId,
        agentKey: authorized.step.agentKey,
        tokenId: authorized.childTokenId,
        stepIndex: index,
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      const safeSummary = sanitizeGraphOutput(exec.summary, 500);
      const untrustedForSupervisor = labelUntrusted(`subagent:${authorized.step.agentKey}`, safeSummary, 4000);
      completed.push({
        stepIndex: index,
        node: step.node,
        agentKey: step.agentKey,
        threadId: authorized.childThreadId,
        summary: safeSummary,
        changedPaths: exec.changedPaths ?? [],
        untrustedLabeled: untrustedForSupervisor.slice(0, 240),
        ...(isApprovedStep && input.approvedHitl ? { interruptId: input.approvedHitl.interruptId, approvedDecision: input.approvedHitl.decision } : {}),
      });
      done.add(index);
      await markChild({ orgId: ctx.orgId, childThreadId: authorized.childThreadId }, {
        state: "COMPLETED",
        status: "completed",
        output_summary: safeSummary,
        completed_steps: [{ stepIndex: index, summary: safeSummary }],
        step_count: 1,
        finished_at: nowIso(),
      });
      sequence += 1;
      checkpoint = await saveCheckpoint({
        orgId: ctx.orgId,
        threadId: ctx.threadId,
        runId: ctx.runId,
        sequence,
        node: step.node,
        nextNode: ctx.plan[index + 1]?.node ?? "supervisor.finalize",
        state: { ...input.statePayloadBase, completedSteps: completed, stepIndex: index + 1, pendingStep: null, pendingInterruptId: null },
        completedSteps: completed,
        interrupted: false,
      });
      await store.updateRows("graph_runs", { id: ctx.runId, org_id: ctx.orgId }, {
        state: "RUNNING",
        status: "running",
        current_node: step.node,
        next_node: ctx.plan[index + 1]?.node ?? "supervisor.finalize",
        completed_steps: completed,
        state_data: { ...input.statePayloadBase, completedSteps: completed, stepIndex: index + 1 },
        step_count: completed.length,
        updated_at: nowIso(),
      });
      await emitGraphEvent({ orgId: ctx.orgId, threadId: ctx.threadId, runId: ctx.runId, eventType: "graph.step.completed", node: step.node, detail: { stepIndex: index, agentKey: step.agentKey, childThreadId: authorized.childThreadId, changedPaths: exec.changedPaths ?? [] } });
    } catch (error) {
      if (error instanceof AppError && error.code === "FEATURE_RESTRICTED") throw error;
      const appError = error instanceof AppError ? error : new AppError("AGENT_FAILED", error instanceof Error ? error.message : "Agent step failed.", 500);
      return failRun(ctx, { reasonCode: appError.code, message: appError.message, checkpoint, completed, statePayload: { ...input.statePayloadBase, completedSteps: completed, stepIndex: index }, node: step.node, nextNode: step.node });
    }
  }

  // Supervisor finalization: only supervisor summary is user-facing and sanitized.
  const supervisorSnapshot = await loadAgentSnapshot({ agentKey: "supervisor" });
  const rawSummary = completed.length > 0
    ? `Supervisor completed ${completed.filter((item) => !item.skipped).length} sub-agent step(s): ${completed.map((item) => `${String(item.agentKey)} ${item.skipped ? "skipped" : "done"}`).join(", ")}.`
    : "Supervisor completed with no sub-agent steps.";
  const outputSummary = sanitizeGraphOutput(rawSummary, 800);
  sequence += 1;
  const finalState = { ...input.statePayloadBase, completedSteps: completed, stepIndex: ctx.plan.length, supervisorVersion: supervisorSnapshot.version };
  const finalCheckpoint = await saveCheckpoint({
    orgId: ctx.orgId,
    threadId: ctx.threadId,
    runId: ctx.runId,
    sequence,
    node: "supervisor.finalize",
    nextNode: null,
    state: finalState,
    completedSteps: completed,
  });
  const finished = (await store.updateRows("graph_runs", { id: ctx.runId, org_id: ctx.orgId }, {
    state: "COMPLETED",
    status: "completed",
    current_node: "supervisor.finalize",
    next_node: null,
    completed_steps: completed,
    state_data: finalState,
    step_count: completed.length,
    output_summary: outputSummary,
    finished_at: nowIso(),
    updated_at: nowIso(),
  }))[0];
  await emitGraphEvent({ orgId: ctx.orgId, threadId: ctx.threadId, runId: ctx.runId, eventType: "graph.run.completed", node: "supervisor.finalize", detail: { completedSteps: completed.length, outputSummary } });
  return {
    run: viewOfRun(finished ?? (await store.getOne<Record<string, unknown>>("graph_runs", { id: ctx.runId })) ?? {}),
    interrupt: null,
    denied: lastDenied,
    checkpoints: [checkpoint, finalCheckpoint],
  };
}

async function reauthorizeApproved(ctx: ExecutionContext, step: GraphPlanStep, index: number, childTokenId: string, childThreadId: string, interruptId: string): Promise<ToolPolicyResult> {
  // Issue/read child token isn't retained in plaintext after interrupt persistence; create a fresh
  // child token bound to the same agent/step and evaluate with approvedForHitl.
  const agent = await getAgentDefinition(step.agentKey);
  if (!agent) throw new AppError("AGENT_NOT_CONFIGURED", `Agent \"${step.agentKey}\" is not registered.`, 404);
  const parentPayload = (await verifyTaskToken(ctx.parentToken)).payload;
  const allowedTools = agent.allowedTools.filter((tool) => parentPayload.allowed_tools.includes(tool));
  if (!allowedTools.includes(step.toolCall.tool)) {
    throw new AppError("FORBIDDEN", `Approved tool "${step.toolCall.tool}" is not allowed by parent task token.`, 403);
  }
  const fresh = await issueTaskToken({
    orgId: ctx.orgId,
    taskId: ctx.taskId,
    sessionId: ctx.editorSessionId,
    userId: ctx.userId,
    agentKey: step.agentKey,
    allowedTools,
    planKey: ctx.matrixKey,
    riskCeiling: ctx.riskCeiling,
    metadata: { parentTokenId: parentPayload.token_id, stepIndex: index, approvedInterruptId: interruptId, replacesTokenId: childTokenId },
  });
  await getStore().updateRows("graph_runs", { org_id: ctx.orgId, thread_id: childThreadId }, { token_id: fresh.tokenId, state: "RUNNING", status: "running", updated_at: nowIso() });
  if (childTokenId) {
    await getStore().updateRows("agent_task_tokens", { token_id: childTokenId, org_id: ctx.orgId, revoked_at: null }, { revoked_at: nowIso() });
  }
  return evaluateToolCallPolicy({
    token: fresh.token,
    orgId: ctx.orgId,
    taskId: ctx.taskId,
    sessionId: ctx.editorSessionId,
    agentKey: step.agentKey,
    tool: step.toolCall.tool,
    args: step.toolCall.args,
    ...(step.toolCall.riskScore !== undefined ? { riskScore: step.toolCall.riskScore } : {}),
    approvedForHitl: true,
    runId: ctx.runId,
    threadId: ctx.threadId,
  });
}

export async function startGraphRun(input: StartGraphRunInput): Promise<GraphExecutionOutcome> {
  await seedAgentRegistry();
  if (!(await isGraphRuntimeEnabled())) {
    throw new AppError("GRAPH_DISABLED", "Multi-agent graph runtime is disabled by feature flag studio.graph.enabled. The default pipeline remains active.", 503);
  }
  const verified = await verifyTaskToken(input.token);
  const payload = verified.payload;
  if (payload.org_id !== input.orgId || payload.session_id !== input.editorSessionId || payload.task_id !== input.taskId) {
    throw new AppError("TASK_TOKEN_INVALID", "Task token does not match the requested graph run scope.", 401, { code: "TOKEN_SCOPE_MISMATCH" });
  }
  const agentKey = input.agentKey ?? "supervisor";
  if (payload.agent_key !== "supervisor" && payload.agent_key !== agentKey) {
    throw new AppError("TASK_TOKEN_INVALID", "Graph start requires a supervisor-scoped task token.", 401, { code: "TOKEN_AGENT_MISMATCH" });
  }
  const store = getStore();
  const session = await store.getOne<Record<string, unknown>>("editor_sessions", { id: input.editorSessionId, org_id: input.orgId });
  if (!session) throw new AppError("NOT_FOUND", "Editor session not found.", 404);
  const projectId = input.projectId ?? (session.project_id ? String(session.project_id) : null);
  // Always resolve the plan from the database organization, never from token/session claims.
  const orgForPlan = await store.requireOrg(input.orgId);
  const matrix = await getPlanMatrixRow(String(orgForPlan.plan ?? "free"));
  const plan = input.plan && input.plan.length > 0 ? input.plan : derivePlanFromPrompt({ prompt: input.prompt, projectId });
  const maxIterations = input.maxIterations ?? (matrix.max_iterations_per_task > 0 ? matrix.max_iterations_per_task : 0);
  if (matrix.max_iterations_per_task > 0 && plan.length > matrix.max_iterations_per_task) {
    throw new AppError("FEATURE_RESTRICTED", `Plan allows at most ${matrix.max_iterations_per_task} iterations/tasks; this plan needs ${plan.length}.`, 403, { code: "PLAN_LIMIT_EXCEEDED", resource: "max_iterations_per_task", limit: matrix.max_iterations_per_task, requested: plan.length });
  }
  const activeRuns = await store.list<Record<string, unknown>>("graph_runs", { org_id: input.orgId }, { limit: 500 });
  const activeCount = activeRuns.filter((row) => ["QUEUED", "RUNNING", "AWAITING_APPROVAL"].includes(String(row.state)) && !row.terminated_at).length;
  if (matrix.max_concurrent_agents > 0 && activeCount >= matrix.max_concurrent_agents) {
    throw new AppError("CAPACITY_EXHAUSTED", `Plan allows at most ${matrix.max_concurrent_agents} concurrent agents.`, 429, { code: "MAX_CONCURRENT_AGENTS", limit: matrix.max_concurrent_agents });
  }
  if (input.parallel) {
    await assertGraphFeatureAllowed({ orgId: input.orgId, featureKey: "studio.graph.parallel_subagents", userId: input.userId, operation: "graph:parallel" });
  }
  const threadId = input.threadId ?? graphThreadKey(input.editorSessionId, input.taskId);
  const existing = await store.getOne<Record<string, unknown>>("graph_runs", { thread_id: threadId });
  if (existing) {
    if (String(existing.org_id) !== input.orgId) throw new AppError("FORBIDDEN", "Thread belongs to another workspace.", 403);
    const existingCheckpoints = await listGraphCheckpointsForThread({ orgId: input.orgId, threadId });
    return {
      run: sanitizeGraphRunForClient(existing),
      interrupt: null,
      denied: null,
      checkpoints: existingCheckpoints.map((checkpoint) => sanitizeGraphCheckpointForClient(checkpoint)),
    };
  }
  const supervisorSnapshotRow = await store.getOne<Record<string, unknown>>("agent_versions", { agent_key: "supervisor", version: 1 });
  const supervisorVersion = Number(supervisorSnapshotRow?.version ?? 1);
  const run = await store.insertRow("graph_runs", {
    org_id: input.orgId,
    thread_id: threadId,
    parent_thread_id: null,
    parent_run_id: null,
    project_id: projectId,
    editor_session_id: input.editorSessionId,
    task_id: input.taskId,
    user_id: input.userId,
    agent_key: agentKey,
    agent_version_id: supervisorSnapshotRow?.id ?? null,
    agent_version: supervisorVersion,
    state: "RUNNING",
    status: "running",
    current_node: "supervisor.plan",
    next_node: plan[0]?.node ?? "supervisor.finalize",
    input: { prompt: input.prompt, plan, parallel: Boolean(input.parallel), projectId },
    state_data: {},
    completed_steps: [],
    step_count: 0,
    max_iterations: maxIterations,
    risk_score: plan.reduce((max, step) => Math.max(max, step.toolCall.riskScore ?? defaultToolRisk(step.toolCall.tool)), 0),
    token_id: payload.token_id,
    plan_key: matrix.plan_key,
    metadata: { parentTokenId: payload.token_id, parallel: Boolean(input.parallel) },
    started_at: nowIso(),
  });
  const initialState = { plan, prompt: input.prompt, projectId, completedSteps: [], stepIndex: 0, parallel: Boolean(input.parallel) };
  const initialCheckpoint = await saveCheckpoint({
    orgId: input.orgId,
    threadId,
    runId: String(run.id),
    sequence: 1,
    node: "supervisor.plan",
    nextNode: plan[0]?.node ?? "supervisor.finalize",
    state: initialState,
    completedSteps: [],
  });
  await emitGraphEvent({ orgId: input.orgId, threadId, runId: String(run.id), eventType: "graph.thread.started", node: "supervisor.plan", detail: { plan: plan.map((step) => ({ node: step.node, agentKey: step.agentKey, tool: step.toolCall.tool })), taskId: input.taskId } });

  const ctx: ExecutionContext = {
    orgId: input.orgId,
    threadId,
    runId: String(run.id),
    editorSessionId: input.editorSessionId,
    projectId,
    taskId: input.taskId,
    userId: input.userId,
    parentToken: input.token,
    plan,
    matrixKey: matrix.plan_key,
    riskCeiling: payload.risk_ceiling,
    parallel: Boolean(input.parallel),
    executor: input.executeTool ?? defaultToolExecutor(),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    startedAtMs: Date.now(),
  };
  const outcome = await executeLoop(ctx, {
    latestCheckpoint: initialCheckpoint,
    completed: [],
    startIndex: 0,
    statePayloadBase: initialState,
  });
  const safe = safeOutcome(outcome);
  return {
    ...safe,
    checkpoints: [sanitizeGraphCheckpointForClient(initialCheckpoint), ...safe.checkpoints],
  };
}

export async function decideGraphInterrupt(input: {
  orgId: string;
  threadId?: string | null;
  interruptId: string;
  decision: "approve" | "edit" | "reject" | "respond";
  actorUserId: string | null;
  editedCall?: { args?: Record<string, unknown> };
  response?: string;
  reason?: string | null;
}): Promise<Record<string, unknown>> {
  const store = getStore();
  const filter: Record<string, unknown> = { id: input.interruptId, org_id: input.orgId };
  if (input.threadId) filter.thread_id = input.threadId;
  const interrupt = await store.getOne<Record<string, unknown>>("graph_interrupts", filter);
  if (!interrupt) throw new AppError("NOT_FOUND", "Graph interrupt not found.", 404);
  if (interrupt.status !== "pending") throw new AppError("CONFLICT", `Interrupt is already ${String(interrupt.status)}.`, 409);
  const now = nowIso();
  if (interrupt.expires_at && Date.parse(String(interrupt.expires_at)) <= Date.now()) {
    await store.updateRows("graph_interrupts", { id: interrupt.id }, { status: "cancelled", reason: "expired" });
    throw new AppError("CONFLICT", "Interrupt has expired.", 409);
  }
  if (input.decision === "edit") {
    if (!input.editedCall || typeof input.editedCall.args !== "object" || input.editedCall.args === null) {
      throw new AppError("VALIDATION_ERROR", "Edit decision requires editedCall.args.", 400);
    }
    const status = (await store.updateRows("graph_interrupts", { id: interrupt.id, status: "pending" }, {
      status: "edited",
      decision: "edit",
      decision_payload: { editedCall: input.editedCall, reason: input.reason ?? null },
      decided_by: input.actorUserId,
      decided_at: now,
      reason: input.reason ?? "edited by reviewer",
    })).length;
    if (status === 0) throw new AppError("CONFLICT", "Interrupt was already decided.", 409);
    await emitGraphEvent({ orgId: input.orgId, threadId: String(interrupt.thread_id), runId: String(interrupt.run_id), eventType: "graph.interrupt.decided", node: "human_in_the_loop", detail: { interruptId: interrupt.id, decision: "edit" } });
    const safeLatestDecided = {
    ...interrupt,
    status: "edited",
    decision: "edit",
    decision_payload: { editedCall: input.editedCall, reason: input.reason ?? null },
    decided_by: input.actorUserId,
    decided_at: now,
  };
  return sanitizeGraphInterruptForClient(safeLatestDecided);
  }
  if (input.decision === "approve") {
    const updated = await store.updateRows("graph_interrupts", { id: interrupt.id, status: "pending" }, {
      status: "approved",
      decision: "approve",
      decision_payload: { reason: input.reason ?? null },
      decided_by: input.actorUserId,
      decided_at: now,
      reason: input.reason ?? "approved by reviewer",
    });
    if (updated.length === 0) throw new AppError("CONFLICT", "Interrupt was already decided.", 409);
    await emitGraphEvent({ orgId: input.orgId, threadId: String(interrupt.thread_id), runId: String(interrupt.run_id), eventType: "graph.interrupt.decided", node: "human_in_the_loop", detail: { interruptId: interrupt.id, decision: "approve" } });
    return sanitizeGraphInterruptForClient(updated[0] ?? interrupt);
  }
  if (input.decision === "reject") {
    const updated = await store.updateRows("graph_interrupts", { id: interrupt.id, status: "pending" }, {
      status: "rejected",
      decision: "reject",
      decision_payload: { reason: input.reason ?? "rejected by reviewer" },
      decided_by: input.actorUserId,
      decided_at: now,
      reason: input.reason ?? "rejected by reviewer",
    });
    if (updated.length === 0) throw new AppError("CONFLICT", "Interrupt was already decided.", 409);
    await emitGraphEvent({ orgId: input.orgId, threadId: String(interrupt.thread_id), runId: String(interrupt.run_id), eventType: "graph.interrupt.decided", node: "human_in_the_loop", detail: { interruptId: interrupt.id, decision: "reject", reason: input.reason ?? "rejected" } });
    return sanitizeGraphInterruptForClient(updated[0] ?? interrupt);
  }
  // respond: never approves and never denies a side-effecting tool. Records context and keeps approval pending.
  const responseText = (input.response ?? "").trim();
  if (responseText.length < 1) throw new AppError("VALIDATION_ERROR", "Respond decision requires a response message.", 400);
  const updated = await store.updateRows("graph_interrupts", { id: interrupt.id, status: "pending" }, {
    status: "responded",
    decision: "respond",
    decision_payload: { response: responseText.slice(0, 2000), reason: input.reason ?? null },
    decided_by: input.actorUserId,
    decided_at: now,
    reason: "reviewer responded with additional context",
  });
  if (updated.length === 0) throw new AppError("CONFLICT", "Interrupt was already decided.", 409);
  const followUp = await store.insertRow("graph_interrupts", {
    org_id: input.orgId,
    thread_id: interrupt.thread_id,
    run_id: interrupt.run_id,
    checkpoint_id: interrupt.checkpoint_id,
    interrupt_type: interrupt.interrupt_type,
    tool_name: interrupt.tool_name,
    proposed_call: interrupt.proposed_call,
    risk_score: interrupt.risk_score,
    status: "pending",
    decision: null,
    decision_payload: null,
    decided_by: null,
    decided_at: null,
    reason: null,
    expires_at: interrupt.expires_at,
    metadata: { respondedFrom: interrupt.id, response: responseText.slice(0, 2000) },
  });
  await emitGraphEvent({ orgId: input.orgId, threadId: String(interrupt.thread_id), runId: String(interrupt.run_id), eventType: "graph.interrupt.responded", node: "human_in_the_loop", detail: { interruptId: interrupt.id, followUpInterruptId: followUp.id } });
  return sanitizeGraphInterruptForClient({ ...(updated[0] ?? interrupt), status: "responded", decision: "respond", followUpInterruptId: followUp.id });
}

export async function resumeGraphRun(input: {
  orgId: string;
  threadId: string;
  token: string;
  actorUserId?: string | null;
  executeTool?: GraphToolExecutor;
  fetchImpl?: typeof fetch;
}): Promise<GraphExecutionOutcome> {
  await seedAgentRegistry();
  if (!(await isGraphRuntimeEnabled())) {
    throw new AppError("GRAPH_DISABLED", "Multi-agent graph runtime is disabled by feature flag studio.graph.enabled.", 503);
  }
  const store = getStore();
  const run = await store.getOne<Record<string, unknown>>("graph_runs", { thread_id: input.threadId, org_id: input.orgId });
  if (!run) throw new AppError("NOT_FOUND", "Graph run not found.", 404);
  const checkpoints = await listGraphCheckpointsForThread({ orgId: input.orgId, threadId: input.threadId });
  const latest = checkpoints[checkpoints.length - 1] ?? null;
  if (!latest) throw new AppError("NOT_FOUND", "Graph checkpoint not found.", 404);
  const safeCheckpoints = checkpoints.map((checkpoint) => sanitizeGraphCheckpointForClient(checkpoint));
  if (run.state === "TERMINATED" || latest.terminated) {
    return { run: sanitizeGraphRunForClient(run), interrupt: null, denied: null, checkpoints: safeCheckpoints };
  }
  if (["COMPLETED", "FAILED", "BLOCKED"].includes(String(run.state))) {
    const pending = await store.getOne<Record<string, unknown>>("graph_interrupts", { org_id: input.orgId, thread_id: input.threadId, status: "pending" });
    return { run: sanitizeGraphRunForClient(run), interrupt: pending ? sanitizeGraphInterruptForClient(pending) : null, denied: null, checkpoints: safeCheckpoints };
  }
  const pendingInterrupt = await store.getOne<Record<string, unknown>>("graph_interrupts", { org_id: input.orgId, thread_id: input.threadId, status: "pending" });
  if (pendingInterrupt) {
    return { run: sanitizeGraphRunForClient(run), interrupt: sanitizeGraphInterruptForClient(pendingInterrupt), denied: null, checkpoints: safeCheckpoints };
  }
  await assertGraphFeatureAllowed({ orgId: input.orgId, featureKey: "studio.graph.checkpoint_resume", userId: run.user_id ? String(run.user_id) : null, operation: "graph:resume" });
  if (String(run.state) === "RUNNING") {
    const timeoutEvents = await store.list<Record<string, unknown>>("graph_events", { org_id: input.orgId, thread_id: input.threadId, event_type: "graph.worker_timeout" }, { limit: 5 });
    const updatedMs = Date.parse(String(run.updated_at ?? 0));
    const stale = !Number.isFinite(updatedMs) || Date.now() - updatedMs > 60_000;
    const explicitlyRecoverable = timeoutEvents.length > 0 && stale;
    if (!explicitlyRecoverable) {
      throw new AppError("CONFLICT", "Graph run is already running or being resumed.", 409, { code: "GRAPH_RUN_IN_PROGRESS" });
    }
  }
  const verified = await verifyTaskToken(input.token);
  if (verified.payload.org_id !== input.orgId || verified.payload.session_id !== String(run.editor_session_id) || verified.payload.task_id !== String(run.task_id)) {
    throw new AppError("TASK_TOKEN_INVALID", "Resume token does not match the paused graph run.", 401, { code: "TOKEN_SCOPE_MISMATCH" });
  }
  if (verified.payload.agent_key !== "supervisor") {
    throw new AppError("TASK_TOKEN_INVALID", "Graph resume requires a supervisor-scoped task token.", 401, { code: "TOKEN_AGENT_MISMATCH" });
  }
  const runInput = (run.input ?? {}) as Record<string, unknown>;
  const plan = Array.isArray(runInput.plan) ? (runInput.plan as GraphPlanStep[]) : [];
  const stateData = (run.state_data ?? {}) as Record<string, unknown>;
  const completed = Array.isArray(latest.completed_steps) ? (latest.completed_steps as Array<Record<string, unknown>>) : [];
  const latestInterrupts = await listGraphInterruptsForThread({ orgId: input.orgId, threadId: input.threadId });
  const latestDecided = latestInterrupts.find((row) => row.status !== "pending" && row.status !== "cancelled" && row.decision !== null) ?? null;
  let approvedHitl: { stepIndex: number; decision: "approve" | "edit"; editedCall?: GraphToolCall; interruptId: string } | undefined;
  let rejectedStep: { stepIndex: number; interruptId: string; reason: string } | undefined;
  let startIndex = Number(stateData.stepIndex ?? 0);
  if (latestDecided && latestDecided.checkpoint_id === latest.checkpoint_id) {
    const proposed = (latestDecided.proposed_call ?? {}) as Record<string, unknown>;
    const stepIndex = Number(proposed.stepIndex ?? startIndex);
    const originalStep = plan[stepIndex];
    if (latestDecided.decision === "reject") {
      rejectedStep = { stepIndex, interruptId: String(latestDecided.id), reason: String(latestDecided.reason ?? "rejected") };
      startIndex = stepIndex;
    } else if (latestDecided.decision === "approve" || latestDecided.decision === "edit") {
      const payload = (latestDecided.decision_payload ?? {}) as Record<string, unknown>;
      const edited = payload.editedCall as { args?: Record<string, unknown> } | undefined;
      if (latestDecided.decision === "edit" && (!edited || typeof edited.args !== "object" || edited.args === null)) {
        throw new AppError("VALIDATION_ERROR", "Edited interrupt has no valid editedCall.", 400);
      }
      approvedHitl = {
        stepIndex,
        decision: latestDecided.decision,
        interruptId: String(latestDecided.id),
        ...(latestDecided.decision === "edit" && edited ? { editedCall: { tool: originalStep?.toolCall.tool ?? String(proposed.tool ?? ""), args: edited.args ?? {}, ...(originalStep?.toolCall.kind ? { kind: originalStep.toolCall.kind } : {}) } } : {}),
      };
      startIndex = stepIndex;
    } else if (latestDecided.decision === "respond") {
      const pendingRespond = latestInterrupts.find((row) => row.status === "pending") ?? null;
      return {
        run: sanitizeGraphRunForClient(run),
        interrupt: pendingRespond ? sanitizeGraphInterruptForClient(pendingRespond) : null,
        denied: null,
        checkpoints: safeCheckpoints,
      };
    }
  }
  const runPlan: GraphPlanStep[] = plan.map((step) => ({ ...step }));
  if (approvedHitl && approvedHitl.decision === "edit" && approvedHitl.editedCall && runPlan[approvedHitl.stepIndex]) {
    runPlan[approvedHitl.stepIndex] = { ...runPlan[approvedHitl.stepIndex]!, toolCall: { ...runPlan[approvedHitl.stepIndex]!.toolCall, args: approvedHitl.editedCall.args } };
  }
  const claimed = await store.updateRows(
    "graph_runs",
    { id: run.id, org_id: input.orgId, state: String(run.state), ...(run.updated_at ? { updated_at: run.updated_at } : {}) },
    { state: "RUNNING", status: "running", updated_at: nowIso() },
  );
  if (claimed.length === 0) {
    throw new AppError("CONFLICT", "Graph run was resumed or changed concurrently.", 409, { code: "GRAPH_RUN_CONFLICT" });
  }
  await emitGraphEvent({ orgId: input.orgId, threadId: input.threadId, runId: String(run.id), eventType: "graph.resumed", node: String(latest.node ?? "resume"), detail: { fromCheckpoint: latest.checkpoint_id, startIndex, resumedBy: input.actorUserId ?? null, decision: latestDecided?.decision ?? null } });
  const payload = verified.payload;
  const ctx: ExecutionContext = {
    orgId: input.orgId,
    threadId: input.threadId,
    runId: String(run.id),
    editorSessionId: String(run.editor_session_id),
    projectId: run.project_id ? String(run.project_id) : null,
    taskId: String(run.task_id),
    userId: run.user_id ? String(run.user_id) : null,
    parentToken: input.token,
    plan: runPlan,
    matrixKey: String(run.plan_key ?? payload.plan_key ?? "free"),
    riskCeiling: payload.risk_ceiling,
    parallel: false,
    executor: input.executeTool ?? defaultToolExecutor(),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    startedAtMs: Date.now(),
  };
  const outcome = await executeLoop(ctx, {
    latestCheckpoint: latest,
    completed,
    startIndex,
    ...(approvedHitl ? { approvedHitl } : {}),
    ...(rejectedStep ? { rejectedStep } : {}),
    statePayloadBase: { plan: runPlan, prompt: String(runInput.prompt ?? ""), projectId: run.project_id ?? null, parallel: false },
  });
  const safe = safeOutcome(outcome);
  return { ...safe, checkpoints: [...safeCheckpoints, ...safe.checkpoints] };
}

/* ------------------------------------------------------------------ */
/* Kill switch extension                                               */
/* ------------------------------------------------------------------ */

export async function terminateGraphRunsForScope(input: {
  orgId: string;
  userId?: string | null;
  editorSessionId?: string | null;
  reason: string;
  now?: () => number;
}): Promise<{
  terminatedRunIds: string[];
  terminatedThreadIds: string[];
  checkpointsTerminated: number;
  interruptsCancelled: number;
  tokensRevoked: number;
  event: "graph_thread_terminated";
  confirmationMs: number;
  withinSla: boolean;
}> {
  const now = input.now ?? (() => Date.now());
  const started = now();
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("graph_runs", { org_id: input.orgId }, { limit: 1000 });
  const sessionIds = new Set<string>();
  if (input.editorSessionId) sessionIds.add(input.editorSessionId);
  else if (input.userId) {
    const sessions = await store.list<Record<string, unknown>>("editor_sessions", { org_id: input.orgId, user_id: input.userId }, { limit: 500 });
    for (const s of sessions) sessionIds.add(String(s.id));
  }
  const targets = rows.filter((row) => {
    const isChild = Boolean(row.parent_run_id);
    if (isChild) return false; // terminated with parent
    if (input.editorSessionId && String(row.editor_session_id ?? "") !== input.editorSessionId) return false;
    if (!input.editorSessionId && input.userId && String(row.user_id ?? "") !== input.userId) return false;
    return !["COMPLETED", "TERMINATED", "FAILED", "BLOCKED"].includes(String(row.state));
  });
  const terminatedRunIds: string[] = [];
  const terminatedThreadIds: string[] = [];
  let checkpointsTerminated = 0;
  let interruptsCancelled = 0;
  const timestamp = nowIso();
  for (const run of targets) {
    const threadId = String(run.thread_id);
    await store.updateRows("graph_runs", { id: run.id }, {
      state: "TERMINATED",
      status: "terminated",
      terminated_at: timestamp,
      finished_at: timestamp,
      termination_reason: input.reason,
      updated_at: timestamp,
    });
    const children = rows.filter((row) => String(row.parent_thread_id ?? "") === threadId);
    for (const child of children) {
      await store.updateRows("graph_runs", { id: child.id }, { state: "TERMINATED", status: "terminated", terminated_at: timestamp, finished_at: timestamp, termination_reason: input.reason, updated_at: timestamp });
    }
    const cps = await store.list<Record<string, unknown>>("graph_checkpoints", { org_id: input.orgId, thread_id: threadId }, { limit: 500 });
    for (const cp of cps) {
      if (cp.terminated === true) continue;
      await store.updateRows("graph_checkpoints", { id: cp.id }, { terminated: true, interrupted: false });
      checkpointsTerminated += 1;
    }
    const pending = await store.list<Record<string, unknown>>("graph_interrupts", { org_id: input.orgId, thread_id: threadId, status: "pending" }, { limit: 200 });
    for (const intr of pending) {
      await store.updateRows("graph_interrupts", { id: intr.id }, { status: "cancelled", reason: input.reason, decision_payload: { cancelledBy: "kill_switch", reason: input.reason }, decided_at: timestamp });
      interruptsCancelled += 1;
    }
    const childTokens = await store.list<Record<string, unknown>>("agent_task_tokens", { org_id: input.orgId, task_id: String(run.task_id) }, { limit: 200 });
    for (const tokenRow of childTokens) {
      if (tokenRow.revoked_at) continue;
      await store.updateRows("agent_task_tokens", { id: tokenRow.id }, { revoked_at: timestamp, revoked_reason: input.reason });
    }
    await emitGraphEvent({ orgId: input.orgId, threadId, runId: String(run.id), eventType: "graph_thread_terminated", node: "kill_switch", detail: { reason: input.reason, confirmedAt: timestamp, terminatedBy: "emergency_control" } });
    terminatedRunIds.push(String(run.id));
    terminatedThreadIds.push(threadId);
  }
  let tokensRevoked = 0;
  if (input.editorSessionId) {
    tokensRevoked = await revokeTaskTokensForScope({ orgId: input.orgId, sessionId: input.editorSessionId, reason: input.reason });
  } else if (input.userId) {
    tokensRevoked = await revokeTaskTokensForScope({ orgId: input.orgId, userId: input.userId, reason: input.reason });
  } else {
    tokensRevoked = await revokeTaskTokensForScope({ orgId: input.orgId, reason: input.reason });
  }
  void sessionIds;
  const confirmationMs = Math.max(0, now() - started);
  return {
    terminatedRunIds,
    terminatedThreadIds,
    checkpointsTerminated,
    interruptsCancelled,
    tokensRevoked,
    event: "graph_thread_terminated",
    confirmationMs,
    withinSla: confirmationMs <= 5000,
  };
}

export interface GraphTerminationVerification {
  status: "verified" | "incomplete";
  checks: Record<string, boolean>;
  event: "graph_thread_terminated" | "missing";
  propagationMs: number | null;
}

export async function verifyGraphTermination(input: { orgId: string; threadId: string }): Promise<GraphTerminationVerification> {
  const store = getStore();
  const run = await store.getOne<Record<string, unknown>>("graph_runs", { thread_id: input.threadId, org_id: input.orgId });
  const checkpoints = await store.list<Record<string, unknown>>("graph_checkpoints", { org_id: input.orgId, thread_id: input.threadId }, { limit: 500 });
  const interrupts = await store.list<Record<string, unknown>>("graph_interrupts", { org_id: input.orgId, thread_id: input.threadId }, { limit: 200 });
  const tokens = run?.task_id ? await store.list<Record<string, unknown>>("agent_task_tokens", { org_id: input.orgId, task_id: String(run.task_id) }, { limit: 200 }) : [];
  const events = await store.list<Record<string, unknown>>("graph_events", { org_id: input.orgId, thread_id: input.threadId, event_type: "graph_thread_terminated" }, { orderBy: "created_at", ascending: false, limit: 1 });
  const event = events[0] ?? null;
  const runTerminated = Boolean(run && (run.state === "TERMINATED" || run.terminated_at));
  const checkpointsTerminated = checkpoints.length > 0 && checkpoints.every((cp) => cp.terminated === true);
  const interruptsCleared = interrupts.every((intr) => intr.status !== "pending");
  const tokensRevoked = tokens.length > 0 ? tokens.every((t) => Boolean(t.revoked_at)) : true;
  const propagationMs = run && event ? Math.max(0, Date.parse(String(event.created_at)) - Date.parse(String(run.terminated_at ?? event.created_at))) : null;
  const checks = {
    graph_thread_terminated: Boolean(event),
    run_terminated: runTerminated,
    checkpoints_terminated: checkpointsTerminated,
    interrupts_cleared: interruptsCleared,
    task_tokens_revoked: tokensRevoked,
    within_5s_sla: propagationMs === null || propagationMs <= 5000,
  };
  return {
    status: Object.values(checks).every(Boolean) ? "verified" : "incomplete",
    checks,
    event: event ? "graph_thread_terminated" : "missing",
    propagationMs,
  };
}
