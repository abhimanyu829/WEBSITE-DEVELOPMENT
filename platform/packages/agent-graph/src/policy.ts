import { getStore, evaluateFeaturePolicy, isDemoModeAllowed } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { canonicalJson, getAgentDefinition } from "@getlayers/agent-registry";
import { sha256Hex, verifyTaskToken, type TaskTokenPayload } from "./token";

export type PolicyDecisionValue = "allow" | "deny" | "require_approval";

export const HITL_TOOLS = new Set([
  "terminal.run",
  "files.delete",
  "connector.call",
  "database.migration.create",
  "deploy.config.update",
  "changeset.commit",
]);

export const DEFAULT_TOOL_RISK: Record<string, number> = {
  "files.read": 5,
  "files.write": 20,
  "files.create": 20,
  "files.delete": 40,
  "terminal.run": 45,
  "test.run": 15,
  "changeset.stage": 25,
  "changeset.inspect": 5,
  "design.tokens.update": 20,
  "docs.search": 5,
  "docs.write": 15,
  "report.summarize": 5,
  "security.scan": 25,
  "database.migration.create": 40,
  "database.migration.validate": 15,
  "deploy.config.update": 40,
  "connector.call": 35,
  "a11y.audit": 10,
  "performance.audit": 10,
  "route_subtask": 5,
  "delegate_subtask": 10,
  "collect_results": 5,
  "finalize_response": 5,
};

export function defaultToolRisk(tool: string): number {
  return DEFAULT_TOOL_RISK[tool] ?? 30;
}

export function toolRequiresHitl(tool: string, riskScore: number, requiresApproval?: boolean): boolean {
  return Boolean(requiresApproval) || HITL_TOOLS.has(tool) || riskScore >= 60;
}

export interface GraphFeatureDecision {
  allowed: boolean;
  currentPlan: string;
  requiredPlans: string[];
  featureKey: string;
}

/** Enforces feature keys through the Phase 17 policy engine (same FEATURE_RESTRICTED everywhere). */
export async function assertGraphFeatureAllowed(input: { orgId: string; featureKey: string; userId?: string | null; operation?: string }): Promise<void> {
  const decision = await evaluateFeaturePolicy(getStore(), {
    orgId: input.orgId,
    featureKey: input.featureKey,
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.operation ? { operation: input.operation } : {}),
  });
  if (!decision.allowed) {
    throw new AppError("FEATURE_RESTRICTED", `${input.featureKey} is not available on the current plan.`, 403, {
      code: "FEATURE_RESTRICTED",
      feature: input.featureKey,
      currentPlan: decision.currentPlan,
      requiredPlans: decision.requiredPlans,
      upgradeUrl: `/pricing?feature=${input.featureKey}`,
      source: decision.source,
    });
  }
}

export async function checkGraphFeature(input: { orgId: string; featureKey: string; userId?: string | null }): Promise<GraphFeatureDecision> {
  const decision = await evaluateFeaturePolicy(getStore(), {
    orgId: input.orgId,
    featureKey: input.featureKey,
    ...(input.userId ? { userId: input.userId } : {}),
  });
  return { allowed: decision.allowed, currentPlan: decision.currentPlan, requiredPlans: decision.requiredPlans, featureKey: input.featureKey };
}

/** Global feature flag studio.graph.enabled gates the graph runtime (default true only when row is absent in demo). */
export async function isGraphRuntimeEnabled(): Promise<boolean> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("feature_flags", { key: "studio.graph.enabled" });
  if (!row) return isDemoModeAllowed();
  return row.enabled !== false;
}

export interface PlanMatrixRow {
  plan_key: string;
  display_name: string;
  alias: string | null;
  agent_access: string[];
  premium_skills: boolean;
  premium_prompts: boolean;
  app_connector_limit: number;
  chat_connector_limit: number;
  custom_connector_limit: number;
  chat_connectors_enabled: boolean;
  custom_connectors_enabled: boolean;
  max_iterations_per_task: number;
  max_concurrent_agents: number;
  graph_checkpoint_resume: boolean;
  graph_parallel_subagents: boolean;
  active: boolean;
  raw: Record<string, unknown>;
}

const DEFAULT_PLAN_MATRIX: Record<string, Omit<PlanMatrixRow, "raw">> = {
  free: {
    plan_key: "free", display_name: "Free", alias: null,
    agent_access: ["supervisor", "coding", "testing", "ui_ux", "documentation", "research"],
    premium_skills: false, premium_prompts: false, app_connector_limit: 0, chat_connector_limit: 0, custom_connector_limit: 0,
    chat_connectors_enabled: false, custom_connectors_enabled: false, max_iterations_per_task: 3, max_concurrent_agents: 1,
    graph_checkpoint_resume: false, graph_parallel_subagents: false, active: true,
  },
  starter: {
    plan_key: "starter", display_name: "Starter", alias: null,
    agent_access: ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "code_review", "documentation", "research", "refactor", "accessibility", "performance"],
    premium_skills: false, premium_prompts: false, app_connector_limit: 5, chat_connector_limit: 0, custom_connector_limit: 0,
    chat_connectors_enabled: false, custom_connectors_enabled: false, max_iterations_per_task: 10, max_concurrent_agents: 1,
    graph_checkpoint_resume: true, graph_parallel_subagents: false, active: true,
  },
  pro: {
    plan_key: "pro", display_name: "Pro", alias: null,
    agent_access: ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "security_review", "code_review", "devops", "documentation", "research", "refactor", "accessibility", "performance"],
    premium_skills: true, premium_prompts: true, app_connector_limit: 15, chat_connector_limit: 10, custom_connector_limit: 2,
    chat_connectors_enabled: true, custom_connectors_enabled: true, max_iterations_per_task: 25, max_concurrent_agents: 3,
    graph_checkpoint_resume: true, graph_parallel_subagents: true, active: true,
  },
  business: {
    plan_key: "business", display_name: "Plus (Business)", alias: "plus",
    agent_access: ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "security_review", "code_review", "devops", "documentation", "research", "refactor", "accessibility", "performance"],
    premium_skills: true, premium_prompts: true, app_connector_limit: 50, chat_connector_limit: 30, custom_connector_limit: 10,
    chat_connectors_enabled: true, custom_connectors_enabled: true, max_iterations_per_task: 50, max_concurrent_agents: 10,
    graph_checkpoint_resume: true, graph_parallel_subagents: true, active: true,
  },
  enterprise: {
    plan_key: "enterprise", display_name: "Enterprise", alias: null,
    agent_access: ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "security_review", "code_review", "devops", "documentation", "research", "refactor", "accessibility", "performance"],
    premium_skills: true, premium_prompts: true, app_connector_limit: -1, chat_connector_limit: -1, custom_connector_limit: -1,
    chat_connectors_enabled: true, custom_connectors_enabled: true, max_iterations_per_task: -1, max_concurrent_agents: -1,
    graph_checkpoint_resume: true, graph_parallel_subagents: true, active: true,
  },
};

export function normalizePlanMatrixKey(planKey: string): string {
  const normalized = String(planKey ?? "free").toLowerCase();
  return normalized === "plus" || normalized === "premium" ? "business" : normalized;
}

export function planMatrixRowFromRow(row: Record<string, unknown>): PlanMatrixRow {
  return {
    plan_key: String(row.plan_key),
    display_name: String(row.display_name ?? row.plan_key),
    alias: row.alias ? String(row.alias) : null,
    agent_access: Array.isArray(row.agent_access) ? row.agent_access.map(String) : [],
    premium_skills: row.premium_skills === true,
    premium_prompts: row.premium_prompts === true,
    app_connector_limit: Number(row.app_connector_limit ?? 0),
    chat_connector_limit: Number(row.chat_connector_limit ?? 0),
    custom_connector_limit: Number(row.custom_connector_limit ?? 0),
    chat_connectors_enabled: row.chat_connectors_enabled === true,
    custom_connectors_enabled: row.custom_connectors_enabled === true,
    max_iterations_per_task: Number(row.max_iterations_per_task ?? 10),
    max_concurrent_agents: Number(row.max_concurrent_agents ?? 1),
    graph_checkpoint_resume: row.graph_checkpoint_resume === true,
    graph_parallel_subagents: row.graph_parallel_subagents === true,
    active: row.active !== false,
    raw: row,
  };
}

export async function getPlanMatrixRow(planKey: string): Promise<PlanMatrixRow> {
  const key = normalizePlanMatrixKey(planKey);
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("studio_plan_matrix", { plan_key: key });
  if (row) return planMatrixRowFromRow(row);
  const fallback = DEFAULT_PLAN_MATRIX[key] ?? DEFAULT_PLAN_MATRIX.free!;
  return { ...fallback, raw: {} };
}

export async function resolveEffectivePlanForOrg(orgId: string): Promise<{ effectivePlan: string; matrix: PlanMatrixRow }> {
  const store = getStore();
  const org = await store.requireOrg(orgId);
  let plan = normalizePlanMatrixKey(String(org.plan ?? "free"));
  const overrides = await store.list<Record<string, unknown>>("subscription_overrides", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 20 });
  const now = Date.now();
  const active = overrides.find((row) => {
    const expires = typeof row.expires_at === "string" ? Date.parse(row.expires_at) : null;
    const status = String(row.status ?? "active");
    return (status === "active" || status === "trialing") && (expires === null || Number.isNaN(expires) || expires > now);
  });
  if (active?.plan_key) plan = normalizePlanMatrixKey(String(active.plan_key));
  return { effectivePlan: plan, matrix: await getPlanMatrixRow(plan) };
}

export async function listPlanMatrix(): Promise<PlanMatrixRow[]> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("studio_plan_matrix", {}, { orderBy: "plan_key", ascending: true, limit: 50 });
  if (rows.length > 0) return rows.map(planMatrixRowFromRow);
  return Object.values(DEFAULT_PLAN_MATRIX).map((row) => ({ ...row, raw: {} }));
}

export interface ToolPolicyInput {
  token: string;
  orgId: string;
  taskId?: string | null;
  sessionId?: string | null;
  agentKey: string;
  tool: string;
  args?: Record<string, unknown>;
  riskScore?: number;
  requiresApproval?: boolean;
  approvedForHitl?: boolean;
  runId?: string | null;
  threadId?: string | null;
  connectorGrantId?: string | null;
}

export interface ToolPolicyResult {
  decision: PolicyDecisionValue;
  allowed: boolean;
  requiresApproval: boolean;
  reasonCode: string;
  reason: string;
  riskScore: number;
  tokenValid: boolean;
  tokenId: string | null;
  payload: TaskTokenPayload | null;
  policyDecisionId: string;
  authorizationId: string;
  details: Record<string, unknown>;
  structuredEvent?: Record<string, unknown>;
}

async function recordPolicyOutcome(input: {
  orgId: string;
  threadId?: string | null;
  runId?: string | null;
  taskId?: string | null;
  sessionId?: string | null;
  agentKey: string;
  tool: string;
  decision: PolicyDecisionValue;
  reasonCode: string;
  reason: string;
  riskScore: number;
  tokenId: string | null;
  tokenValid: boolean;
  connectorGrantId?: string | null;
  policyDecision: Record<string, unknown>;
}): Promise<{ decisionId: string; authorizationId: string }> {
  const store = getStore();
  const decisionRow = await store.insertRow("security_policy_decisions", {
    org_id: input.orgId,
    thread_id: input.threadId ?? null,
    run_id: input.runId ?? null,
    task_id: input.taskId ?? null,
    session_id: input.sessionId ?? null,
    agent_key: input.agentKey,
    tool_name: input.tool,
    decision: input.decision,
    reason_code: input.reasonCode,
    reason: input.reason,
    risk_score: input.riskScore,
    token_id: input.tokenId,
    policy_decision: input.policyDecision,
  });
  const authRow = await store.insertRow("agent_tool_authorizations", {
    org_id: input.orgId,
    task_id: input.taskId ?? null,
    session_id: input.sessionId ?? null,
    run_id: input.runId ?? null,
    thread_id: input.threadId ?? null,
    agent_key: input.agentKey,
    tool_name: input.tool,
    authorization_result: input.decision,
    reason_code: input.reasonCode,
    token_id: input.tokenId,
    token_valid: input.tokenValid,
    policy_decision_id: decisionRow.id,
    connector_grant_id: input.connectorGrantId ?? null,
    metadata: { policyDecision: input.policyDecision },
  });
  if (input.decision === "deny" && input.threadId) {
    const structuredEvent = {
      type: "PolicyDenied",
      code: input.reasonCode,
      reason: input.reason,
      agentKey: input.agentKey,
      tool: input.tool,
      taskId: input.taskId ?? null,
      tokenId: input.tokenId,
      policyDecisionId: String(decisionRow.id),
      riskScore: input.riskScore,
      timestamp: new Date().toISOString(),
    };
    await store.insertRow("graph_events", {
      org_id: input.orgId,
      thread_id: input.threadId,
      run_id: input.runId ?? null,
      event_type: "PolicyDenied",
      node: "policy_engine",
      detail: structuredEvent,
    });
    return { decisionId: String(decisionRow.id), authorizationId: String(authRow.id) };
  }
  return { decisionId: String(decisionRow.id), authorizationId: String(authRow.id) };
}

/**
 * Backend policy engine. Validates the signed task token, agent tool allowlist,
 * active session grant, plan entitlement, risk ceiling and HITL requirement
 * before any tool call can be proposed as allowed.
 */
export async function evaluateToolCallPolicy(input: ToolPolicyInput): Promise<ToolPolicyResult> {
  // Caller-provided risk may only raise the risk, never lower the tool default.
  const riskScore = Math.max(defaultToolRisk(input.tool), Number.isFinite(input.riskScore) ? Number(input.riskScore) : 0);
  const baseDecision: Record<string, unknown> = {
    tool: input.tool,
    agentKey: input.agentKey,
    argsHash: sha256Hex(canonicalJson(input.args ?? {})),
    riskScore,
    requiresApproval: Boolean(input.requiresApproval),
  };

    const finish = async (outcome: {
    decision: PolicyDecisionValue;
    reasonCode: string;
    reason: string;
    tokenValid: boolean;
    tokenId: string | null;
    payload?: TaskTokenPayload | null;
    extra?: Record<string, unknown>;
  }): Promise<ToolPolicyResult> => {
    const policyDecision = { ...baseDecision, ...(outcome.extra ?? {}) };
    const recorded = await recordPolicyOutcome({
      orgId: input.orgId,
      threadId: input.threadId ?? null,
      runId: input.runId ?? null,
      taskId: input.taskId ?? outcome.payload?.task_id ?? null,
      sessionId: input.sessionId ?? outcome.payload?.session_id ?? null,
      agentKey: input.agentKey,
      tool: input.tool,
      decision: outcome.decision,
      reasonCode: outcome.reasonCode,
      reason: outcome.reason,
      riskScore,
      tokenId: outcome.tokenId,
      tokenValid: outcome.tokenValid,
      connectorGrantId: input.connectorGrantId ?? null,
      policyDecision,
    });
    const structuredEvent = outcome.decision === "deny" ? {
      type: "PolicyDenied",
      code: outcome.reasonCode,
      reason: outcome.reason,
      agentKey: input.agentKey,
      tool: input.tool,
      tokenId: outcome.tokenId,
      policyDecisionId: recorded.decisionId,
      riskScore,
    } : undefined;
    return {
      decision: outcome.decision,
      allowed: outcome.decision === "allow",
      requiresApproval: outcome.decision === "require_approval",
      reasonCode: outcome.reasonCode,
      reason: outcome.reason,
      riskScore,
      tokenValid: outcome.tokenValid,
      tokenId: outcome.tokenId,
      payload: outcome.payload ?? null,
      policyDecisionId: recorded.decisionId,
      authorizationId: recorded.authorizationId,
      details: policyDecision,
      ...(structuredEvent ? { structuredEvent } : {}),
    };
  };

  let verified: { payload: TaskTokenPayload; row: Record<string, unknown> };
  try {
    verified = await verifyTaskToken(input.token);
  } catch (error) {
    const code = error instanceof AppError ? (error.details as { code?: string } | undefined)?.code ?? "TOKEN_INVALID" : "TOKEN_INVALID";
    const message = error instanceof Error ? error.message : "Task token verification failed.";
    return finish({ decision: "deny", reasonCode: code, reason: message, tokenValid: false, tokenId: null });
  }
  const payload = verified.payload;
  const tokenId = payload.token_id;
  if (payload.org_id !== input.orgId) {
    return finish({ decision: "deny", reasonCode: "TOKEN_SCOPE_MISMATCH", reason: "Task token is bound to a different organization.", tokenValid: false, tokenId, payload });
  }
  if (payload.agent_key !== input.agentKey) {
    return finish({ decision: "deny", reasonCode: "TOKEN_AGENT_MISMATCH", reason: `Task token is bound to agent \"${payload.agent_key}\", not \"${input.agentKey}\".`, tokenValid: false, tokenId, payload });
  }
  if (input.taskId && payload.task_id !== input.taskId) {
    return finish({ decision: "deny", reasonCode: "TOKEN_TASK_MISMATCH", reason: "Task token is bound to a different task.", tokenValid: false, tokenId, payload });
  }
  if (input.sessionId && payload.session_id !== input.sessionId) {
    return finish({ decision: "deny", reasonCode: "TOKEN_SESSION_MISMATCH", reason: "Task token is bound to a different editor session.", tokenValid: false, tokenId, payload });
  }
  if (!payload.allowed_tools.includes(input.tool)) {
    return finish({ decision: "deny", reasonCode: "TOOL_NOT_IN_TOKEN", reason: `Tool \"${input.tool}\" is not in the signed token allowlist.`, tokenValid: true, tokenId, payload });
  }
  const agent = await getAgentDefinition(input.agentKey);
  if (!agent) {
    return finish({ decision: "deny", reasonCode: "AGENT_NOT_REGISTERED", reason: `Agent \"${input.agentKey}\" is not registered.`, tokenValid: true, tokenId, payload });
  }
  if ((agent as { active?: boolean }).active === false) {
    return finish({ decision: "deny", reasonCode: "AGENT_DISABLED", reason: `Agent \"${input.agentKey}\" is deactivated.`, tokenValid: true, tokenId, payload });
  }
  if (!agent.allowedTools.includes(input.tool)) {
    return finish({ decision: "deny", reasonCode: "TOOL_NOT_ALLOWED_FOR_AGENT", reason: `Agent \"${input.agentKey}\" is not allowed to call \"${input.tool}\".`, tokenValid: true, tokenId, payload });
  }
  const store = getStore();
  const session = await store.getOne<Record<string, unknown>>("editor_sessions", { id: payload.session_id, org_id: input.orgId });
  if (!session) {
    return finish({ decision: "deny", reasonCode: "SESSION_GRANT_MISSING", reason: "Editor session grant is missing.", tokenValid: true, tokenId, payload });
  }
  if (!["ACTIVE", "IDLE"].includes(String(session.status))) {
    return finish({ decision: "deny", reasonCode: "SESSION_TERMINATED", reason: "Editor session is not active.", tokenValid: true, tokenId, payload });
  }
  // Session-scoped permission rows, when present, must include an unexpired,
  // non-revoked grant that covers the requested tool.
  const permissions = await store.list<Record<string, unknown>>("editor_session_permissions", { org_id: input.orgId, session_id: payload.session_id }, { limit: 100 });
  if (permissions.length > 0) {
    const now = Date.now();
    const activePermissions = permissions.filter((row) => !row.revoked_at && Date.parse(String(row.expires_at ?? 0)) > now);
    if (activePermissions.length === 0) {
      return finish({ decision: "deny", reasonCode: "SESSION_GRANT_REVOKED", reason: "No active session permission remains.", tokenValid: true, tokenId, payload });
    }
    const covers = (permission: string, tool: string): boolean => {
      if (permission === tool || permission === "*") return true;
      if (permission === "files.read") return ["files.read", "files.search", "report.summarize", "changeset.inspect", "security.scan", "docs.search"].includes(tool);
      if (permission === "files.write") return ["files.write", "files.create", "files.delete", "files.replace", "changeset.stage", "design.tokens.update", "database.migration.create", "database.migration.validate", "deploy.config.update", "docs.write"].includes(tool);
      if (permission === "terminal.request") return tool.startsWith("terminal.") || ["test.run"].includes(tool);
      if (permission === "preview.view") return tool.startsWith("preview.");
      return false;
    };
    if (!activePermissions.some((row) => covers(String(row.permission), input.tool))) {
      return finish({ decision: "deny", reasonCode: "SESSION_PERMISSION_MISSING", reason: `Session has no active permission covering \"${input.tool}\".`, tokenValid: true, tokenId, payload });
    }
  }
  try {
    const entitlement = await evaluateFeaturePolicy(store, { orgId: input.orgId, featureKey: `studio.agent.${input.agentKey}`, ...(payload.user_id ? { userId: payload.user_id } : {}) });
    if (!entitlement.allowed) {
      return finish({
        decision: "deny",
        reasonCode: "FEATURE_RESTRICTED",
        reason: `Agent \"${input.agentKey}\" is not entitled on the current plan.`,
        tokenValid: true,
        tokenId,
        payload,
        extra: { featureKey: `studio.agent.${input.agentKey}`, currentPlan: entitlement.currentPlan, requiredPlans: entitlement.requiredPlans, source: entitlement.source },
      });
    }
  } catch {
    return finish({ decision: "deny", reasonCode: "FEATURE_CHECK_FAILED", reason: "Plan entitlement could not be verified. Failing closed.", tokenValid: true, tokenId, payload });
  }
  if (riskScore > payload.risk_ceiling) {
    return finish({ decision: "deny", reasonCode: "RISK_CEILING_EXCEEDED", reason: `Risk score ${riskScore} exceeds token ceiling ${payload.risk_ceiling}.`, tokenValid: true, tokenId, payload });
  }
  const { verifyToolIntent } = await import("@getlayers/context-security");
  const FILE_CONTENT_TOOLS = new Set([
    "files.write",
    "files.create",
    "design.tokens.update",
    "docs.write",
    "database.migration.create",
    "deploy.config.update",
  ]);
  const intentArgs = FILE_CONTENT_TOOLS.has(input.tool)
    ? Object.fromEntries(Object.entries(input.args ?? {}).filter(([k]) => k !== "content"))
    : (input.args ?? {});
  const intent = verifyToolIntent({ tool: input.tool, args: intentArgs });
  if (!intent.allowed) {
    return finish({ decision: "deny", reasonCode: intent.code, reason: intent.reason, tokenValid: true, tokenId, payload });
  }
  if (!input.approvedForHitl && toolRequiresHitl(input.tool, riskScore, input.requiresApproval)) {
    return finish({ decision: "require_approval", reasonCode: "HITL_REQUIRED", reason: `Tool \"${input.tool}\" requires human approval before execution.`, tokenValid: true, tokenId, payload });
  }
  return finish({ decision: "allow", reasonCode: "ALLOWED", reason: "Authorized by backend policy engine.", tokenValid: true, tokenId, payload });
}
