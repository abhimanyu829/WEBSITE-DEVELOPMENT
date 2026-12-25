import { AppError } from "@getlayers/shared";
import { AGENT_LIFECYCLE_STEPS, assertAgentTransition, type AgentLifecycleStep, type AgentState } from "./state-machine";
import { sanitizeAgentSummary, validateAgentResponse, type StructuredAgentResponse } from "../output/output-sanitizer";
import type { TaskClassification } from "./task-classifier";

export interface ProposedToolCall {
  tool: string;
  kind?: "internal" | "connector" | "mcp" | "skill" | "terminal";
  args: Record<string, unknown>;
  summary?: string;
}

export interface ModelCallResult {
  summary: string;
  toolCalls: ProposedToolCall[];
  tokenInput: number;
  tokenOutput: number;
  costEstimate: number;
  provider: string;
  modelConfigId?: string | null;
}

export interface AgentRunPlan {
  summary: string;
  toolCalls: ProposedToolCall[];
}

export interface AgentOrchestratorDeps {
  runId: string;
  sessionId: string;
  projectId: string;
  orgId: string;
  userId: string;
  prompt: string;
  classification: TaskClassification;
  autoApproveAllowed: boolean;

  /** Step 1-8 preconditions. Each throws AppError on failure. */
  authenticate(): Promise<void>;
  resolveWorkspace(): Promise<{ workspaceId: string }>;
  verifyOwnership(): Promise<void>;
  checkEntitlement(): Promise<void>;
  checkAccountRestrictions(): Promise<void>;
  checkCreditsAndLimits(): Promise<void>;
  evaluateSecurityRisk(): Promise<{ allowed: boolean; blockedReason?: string }>;

  updateState(next: AgentState, detail?: Record<string, unknown>): Promise<void>;
  recordStep(stepNumber: number, step: AgentLifecycleStep, status: "started" | "completed" | "failed" | "skipped", detail?: Record<string, unknown>): Promise<void>;
  loadContext(): Promise<{ contextText: string; files: Array<{ path: string; content: string }>; contextBytes: number }>;
  generatePlan(context: { contextText: string; files: Array<{ path: string; content: string }>; contextBytes: number }): Promise<ModelCallResult>;
  authorizeToolCall(call: ProposedToolCall, index: number): Promise<{ allowed: boolean; code?: string; reason?: string; approvalRequired?: boolean }>;
  /** Optional pre-approval preparation (e.g. stage files and create a changeset) that must not run side effects. */
  prepareForApproval?(calls: ProposedToolCall[]): Promise<void>;
  applyToolCall(call: ProposedToolCall, index: number): Promise<{ summary: string; changedPaths: string[] }>;
  runTerminalTasks?(calls: ProposedToolCall[]): Promise<{ passed: boolean; summary: string; failed: boolean }>;
  runValidation(): Promise<{ ok: boolean; summary: string; statuses: Array<{ step: string; status: string; detail?: string }>; securityStatus: string }>;
  refreshPreview(): Promise<void>;
  /** Called when approval is needed (level >=3 or not auto-approved). Returns pending state info. */
  requestApproval(): Promise<{ approvalLevel: number; requiresAdmin: boolean }>;
  commit(): Promise<{ revisionId: string; changesetId: string; committed: boolean }>;
  recordExecutionHistory(result: { state: AgentState; summary: string; refusal: boolean; toolCalls: ProposedToolCall[]; error?: string | null; tokenInput: number; tokenOutput: number; costEstimate: number; provider?: string | null; modelConfigId?: string | null }): Promise<void>;
  onSecurityEvent?(event: { type: string; detail: Record<string, unknown> }): Promise<void>;
}

export interface AgentOrchestratorOutcome {
  runId: string;
  state: AgentState;
  executionStatus: "succeeded" | "failed" | "blocked" | "cancelled" | "awaiting_approval";
  summary: string;
  refusal: boolean;
  response: StructuredAgentResponse | null;
  toolCalls: ProposedToolCall[];
  changedPaths: string[];
  error?: string | null;
  validation?: { ok: boolean; summary: string; statuses: Array<{ step: string; status: string; detail?: string }>; securityStatus: string } | null;
  committed: boolean;
  approvalRequired: boolean;
  model: { provider: string; modelConfigId: string | null; tokenInput: number; tokenOutput: number; costEstimate: number } | null;
}

let stepCounter = 0;

/**
 * Phase 25 agent orchestrator: executes the 26-step lifecycle in a bounded, recoverable way.
 * The agent never executes generated code in the control plane; tool execution is delegated to
 * authorized deps (isolated workspace, broker, terminal broker, changeset validation).
 */
export async function runAgentOrchestrator(deps: AgentOrchestratorDeps): Promise<AgentOrchestratorOutcome> {
  let state: AgentState = "QUEUED";
  stepCounter = 0;
  const toolCalls: ProposedToolCall[] = [];
  const changedPaths: string[] = [];
  let modelUsage: AgentOrchestratorOutcome["model"] = null;

  const recordStep = async (step: AgentLifecycleStep, status: "started" | "completed" | "failed" | "skipped", detail?: Record<string, unknown>) => {
    await deps.recordStep(++stepCounter, step, status, detail);
  };
  const transition = async (to: AgentState, detail?: Record<string, unknown>) => {
    assertAgentTransition(state, to);
    state = to;
    await deps.updateState(to, detail);
  };
  const fail = async (error: unknown, failureState: "FAILED" | "BLOCKED" = "FAILED"): Promise<AgentOrchestratorOutcome> => {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AppError ? error.code : "AGENT_FAILED";
    try {
      if (state !== failureState) await transition(failureState, { error: message, code });
    } catch {
      state = failureState;
      await deps.updateState(failureState, { error: message, code }).catch(() => undefined);
    }
    const safeSummary = failureState === "BLOCKED" ? "The task was blocked by a security or policy restriction." : `The task could not be completed: ${message}`;
    const sanitized = sanitizeAgentSummary(safeSummary);
    await deps.recordExecutionHistory({ state: failureState, summary: sanitized.summary, refusal: false, toolCalls, error: message, tokenInput: modelUsage?.tokenInput ?? 0, tokenOutput: modelUsage?.tokenOutput ?? 0, costEstimate: modelUsage?.costEstimate ?? 0, provider: modelUsage?.provider ?? null, modelConfigId: modelUsage?.modelConfigId ?? null }).catch(() => undefined);
    return {
      runId: deps.runId,
      state: failureState,
      executionStatus: failureState === "BLOCKED" ? "blocked" : "failed",
      summary: sanitized.summary,
      refusal: false,
      response: null,
      toolCalls,
      changedPaths,
      error: message,
      validation: null,
      committed: false,
      approvalRequired: false,
      model: modelUsage,
    };
  };

  try {
    await recordStep("receive", "completed", { promptLength: deps.prompt.length });
    await transition("PLANNING");
    await recordStep("authenticate", "started");
    await deps.authenticate();
    await recordStep("authenticate", "completed");
    await recordStep("resolve_project_workspace", "started");
    const { workspaceId } = await deps.resolveWorkspace();
    await recordStep("resolve_project_workspace", "completed", { workspaceId });
    await recordStep("verify_ownership", "started");
    await deps.verifyOwnership();
    await recordStep("verify_ownership", "completed");
    await recordStep("check_entitlement", "started");
    await deps.checkEntitlement();
    await recordStep("check_entitlement", "completed");
    await recordStep("check_account_restrictions", "started");
    await deps.checkAccountRestrictions();
    await recordStep("check_account_restrictions", "completed");
    await recordStep("check_credits_limits", "started");
    await deps.checkCreditsAndLimits();
    await recordStep("check_credits_limits", "completed");
    await recordStep("classify_task", "completed", { taskType: deps.classification.taskType, approvalLevel: deps.classification.approvalLevel, taskTypes: deps.classification.taskTypes });
    await recordStep("evaluate_security_risk", "started");
    const risk = await deps.evaluateSecurityRisk();
    if (!risk.allowed) {
      await recordStep("evaluate_security_risk", "failed", { reason: risk.blockedReason ?? "blocked" });
      await deps.onSecurityEvent?.({ type: "agent.policy.denied", detail: { reason: risk.blockedReason ?? "security risk blocked", runId: deps.runId } });
      return await fail(new AppError("PROHIBITED_OPERATION", risk.blockedReason ?? "Task blocked by security policy."), "BLOCKED");
    }
    await recordStep("evaluate_security_risk", "completed");

    await transition("CONTEXT_LOADING");
    await recordStep("determine_required_context", "started");
    const context = await deps.loadContext();
    await recordStep("determine_required_context", "completed", { files: context.files.map((f) => f.path), contextBytes: context.contextBytes });
    await recordStep("generate_plan", "started");
    let modelResult: ModelCallResult;
    try {
      modelResult = await deps.generatePlan({ contextText: context.contextText, files: context.files, contextBytes: context.contextBytes });
    } catch (error) {
      await recordStep("generate_plan", "failed", { error: error instanceof Error ? error.message : "model failed" });
      throw error;
    }
    modelUsage = { provider: modelResult.provider, modelConfigId: modelResult.modelConfigId ?? null, tokenInput: modelResult.tokenInput, tokenOutput: modelResult.tokenOutput, costEstimate: modelResult.costEstimate };
    await recordStep("generate_plan", "completed", { proposedToolCalls: modelResult.toolCalls.length });
    toolCalls.push(...modelResult.toolCalls);
    await recordStep("identify_files_services", "completed", { files: modelResult.toolCalls.flatMap((c) => (typeof c.args.path === "string" ? [c.args.path] : [])), tools: modelResult.toolCalls.map((c) => c.tool) });

    await recordStep("validate_tool_permissions", "started");
    let needsApproval = false;
    for (let index = 0; index < toolCalls.length; index += 1) {
      const call = toolCalls[index]!;
      const auth = await deps.authorizeToolCall(call, index);
      if (!auth.allowed) {
        await deps.onSecurityEvent?.({ type: "agent.policy.denied", detail: { tool: call.tool, code: auth.code ?? "FORBIDDEN", reason: auth.reason ?? "policy denied" } });
        await recordStep("validate_tool_permissions", "failed", { tool: call.tool, code: auth.code, reason: auth.reason });
        return await fail(new AppError((auth.code ?? "FORBIDDEN") as never, auth.reason ?? "Tool call denied by policy.", 403), "BLOCKED");
      }
      if (auth.approvalRequired) needsApproval = true;
    }
    await recordStep("validate_tool_permissions", "completed");
    const approvalGateRequired = deps.classification.approvalLevel >= 3 || (deps.classification.approvalLevel === 1 && !deps.autoApproveAllowed) || needsApproval;
    if (approvalGateRequired) {
      // Blocking approval gate: no tool side effects or terminal tasks may run
      // before approval is requested and granted.
      await recordStep("request_approval_if_needed", "started", { approvalRequired: true, toolApprovalRequired: needsApproval });
      await deps.prepareForApproval?.(toolCalls);
      await transition("IMPLEMENTING");
      const approval = await deps.requestApproval();
      await recordStep("request_approval_if_needed", "completed", approval);
      await transition("AWAITING_APPROVAL");
      const pendingSummary = sanitizeAgentSummary(modelResult.summary || "Task prepared and awaiting approval.");
      const pendingResponse = validateAgentResponse({
        summary: pendingSummary.summary,
        featuresImplemented: changedPaths.length > 0 ? [`${changedPaths.length} file(s) prepared`] : [],
        functionalityChanged: changedPaths,
        approvalRequired: true,
        nextPermittedAction: "Review and approve the changeset.",
      });
      await deps.recordExecutionHistory({
        state: "AWAITING_APPROVAL",
        summary: pendingResponse.summary,
        refusal: pendingSummary.blocked,
        toolCalls,
        tokenInput: modelResult.tokenInput,
        tokenOutput: modelResult.tokenOutput,
        costEstimate: modelResult.costEstimate,
        provider: modelResult.provider,
        modelConfigId: modelResult.modelConfigId ?? null,
      });
      return {
        runId: deps.runId,
        state: "AWAITING_APPROVAL",
        executionStatus: "awaiting_approval",
        summary: pendingResponse.summary,
        refusal: pendingSummary.blocked,
        response: pendingResponse,
        toolCalls,
        changedPaths,
        validation: null,
        committed: false,
        approvalRequired: true,
        model: modelUsage,
      };
    }
    await recordStep("request_approval_if_needed", "skipped", { approvalRequired: false });
    await recordStep("execute_authorized_inspection", "completed", { authorizedFiles: context.files.length });
    await recordStep("prepare_isolated_workspace", "completed", { workspaceId });

    await transition("IMPLEMENTING");
    await recordStep("implement_changes", "started");
    for (let index = 0; index < toolCalls.length; index += 1) {
      const call = toolCalls[index]!;
      const applied = await deps.applyToolCall(call, index);
      changedPaths.push(...applied.changedPaths);
    }
    await recordStep("implement_changes", "completed", { changedPaths });

    await transition("VALIDATING");
    await recordStep("validate_files", "started");
    const validation = await deps.runValidation();
    await recordStep("validate_files", validation.ok ? "completed" : "failed", { summary: validation.summary, statuses: validation.statuses });
    if (!validation.ok) {
      await recordStep("run_terminal_tasks", "failed", { summary: validation.summary });
      await deps.recordExecutionHistory({ state: "FAILED", summary: sanitizeAgentSummary("Validation failed. The previous revision remains intact.").summary, refusal: false, toolCalls, error: validation.summary, tokenInput: modelResult.tokenInput, tokenOutput: modelResult.tokenOutput, costEstimate: modelResult.costEstimate, provider: modelResult.provider, modelConfigId: modelResult.modelConfigId ?? null });
      await transition("FAILED", { error: validation.summary });
      return {
        runId: deps.runId,
        state: "FAILED",
        executionStatus: "failed",
        summary: "Validation failed. The previous verified revision remains intact and can be retried.",
        refusal: false,
        response: null,
        toolCalls,
        changedPaths,
        error: validation.summary,
        validation,
        committed: false,
        approvalRequired: false,
        model: modelUsage,
      };
    }
    await transition("TESTING");
    await recordStep("run_terminal_tasks", "started");
    let terminalSummary = "No terminal tasks were required.";
    if (deps.runTerminalTasks) {
      const terminalResult = await deps.runTerminalTasks(toolCalls.filter((call) => call.kind === "terminal"));
      terminalSummary = terminalResult.summary;
      if (!terminalResult.passed) {
        await recordStep("run_terminal_tasks", "failed", { summary: terminalResult.summary });
        await deps.recordExecutionHistory({ state: "FAILED", summary: "Tests or terminal validation failed. The previous revision remains intact.", refusal: false, toolCalls, error: terminalResult.summary, tokenInput: modelResult.tokenInput, tokenOutput: modelResult.tokenOutput, costEstimate: modelResult.costEstimate, provider: modelResult.provider, modelConfigId: modelResult.modelConfigId ?? null });
        await transition("FAILED", { error: terminalResult.summary });
        return { runId: deps.runId, state: "FAILED", executionStatus: "failed", summary: "Tests failed. The previous verified revision remains intact and can be retried.", refusal: false, response: null, toolCalls, changedPaths, error: terminalResult.summary, validation, committed: false, approvalRequired: false, model: modelUsage };
      }
    }
    await recordStep("run_terminal_tasks", "completed", { summary: terminalSummary });
    await recordStep("execute_tests", "completed", { summary: terminalSummary });
    await recordStep("security_checks", "completed", { securityStatus: validation.securityStatus });

    await recordStep("generate_protected_summary", "started");
    const sanitizedSummary = sanitizeAgentSummary(modelResult.summary || "Task completed.");
    if (sanitizedSummary.blocked) {
      await deps.onSecurityEvent?.({ type: "security.source_disclosure_blocked", detail: { reasons: sanitizedSummary.reasons, runId: deps.runId } });
    }
    const willRequireApproval = deps.classification.approvalLevel >= 3 || (deps.classification.approvalLevel === 1 && !deps.autoApproveAllowed) || needsApproval;
    const response = validateAgentResponse({
      summary: sanitizedSummary.summary,
      featuresImplemented: changedPaths.length > 0 ? [`${changedPaths.length} file(s) modified`] : [],
      functionalityChanged: changedPaths,
      testsPassed: validation.statuses.filter((s) => s.status === "passed").length,
      testsFailed: validation.statuses.filter((s) => s.status === "failed").length,
      warnings: sanitizedSummary.blocked ? ["Model output was withheld by output protection."] : [],
      approvalRequired: willRequireApproval,
      nextPermittedAction: willRequireApproval ? "Review and approve the changeset." : null,
    });
    await recordStep("generate_protected_summary", "completed", { blocked: sanitizedSummary.blocked });
    await recordStep("refresh_preview", "started");
    await deps.refreshPreview();
    await recordStep("refresh_preview", "completed");

    const requiresApproval = deps.classification.approvalLevel >= 3 || (deps.classification.approvalLevel === 1 && !deps.autoApproveAllowed) || needsApproval;
    if (requiresApproval) {
      await recordStep("request_final_approval", "started");
      const approval = await deps.requestApproval();
      await recordStep("request_final_approval", "completed", approval);
      await transition("AWAITING_APPROVAL");
      await deps.recordExecutionHistory({ state: "AWAITING_APPROVAL", summary: response.summary, refusal: sanitizedSummary.blocked, toolCalls, tokenInput: modelResult.tokenInput, tokenOutput: modelResult.tokenOutput, costEstimate: modelResult.costEstimate, provider: modelResult.provider, modelConfigId: modelResult.modelConfigId ?? null });
      return {
        runId: deps.runId,
        state: "AWAITING_APPROVAL",
        executionStatus: "awaiting_approval",
        summary: response.summary,
        refusal: sanitizedSummary.blocked,
        response,
        toolCalls,
        changedPaths,
        validation,
        committed: false,
        approvalRequired: true,
        model: modelUsage,
      };
    }

    await recordStep("request_final_approval", "skipped", { reason: "Auto-approved by policy" });
    await recordStep("commit_revision", "started");
    const committed = await deps.commit();
    await recordStep("commit_revision", "completed", { changesetId: committed.changesetId, revisionId: committed.revisionId });
    await transition("COMPLETED");
    await recordStep("record_execution_history", "completed");
    await deps.recordExecutionHistory({ state: "COMPLETED", summary: response.summary, refusal: sanitizedSummary.blocked, toolCalls, tokenInput: modelResult.tokenInput, tokenOutput: modelResult.tokenOutput, costEstimate: modelResult.costEstimate, provider: modelResult.provider, modelConfigId: modelResult.modelConfigId ?? null });
    return {
      runId: deps.runId,
      state: "COMPLETED",
      executionStatus: "succeeded",
      summary: response.summary,
      refusal: sanitizedSummary.blocked,
      response,
      toolCalls,
      changedPaths,
      validation,
      committed: true,
      approvalRequired: false,
      model: modelUsage,
    };
  } catch (error) {
    return await fail(error);
  }
}

export { AGENT_LIFECYCLE_STEPS };
