import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { redactSecrets, labelUntrusted } from "@getlayers/context-security";
import { verifySkillIntegrity } from "@getlayers/skills";
import {
  runAgentOrchestrator,
  classifyTask,
  resolveProjectContext,
  sanitizeAgentSummary,
  validateCommandForFramework,
  type AgentState,
  type ApprovalLevel,
  type ProposedToolCall,
} from "@getlayers/agent-runtime";
import { executeGatewayTool, connectorInputSchemas, type GatewayGrant, type SkillGatewayRecord } from "@getlayers/tool-gateway";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import {
  assertSessionUsable,
  getEditorSessionForOrg,
  provisionWorkspace,
  verifySessionPermission,
} from "@/features/agent/sessions";
import {
  brokerWriteStaged,
  createChangeset,
  getChangesetSummary,
  recordContextAccess,
  requestChangesetApproval,
  validateChangeset,
  autoCommitChangeset,
  approveChangeset,
  rejectChangeset,
  validateStagedPath,
  type StagedFileInput,
} from "@/features/agent/changesets";
import { invokeAgentModel } from "@/features/agent/model";
import { assertGlobalControlEnabled, assertRuntimeAccessAllowed, assertUsageLimit, emitRuntimeEvent, getRuntimeUsageLimits } from "@/features/security/guard";
import { ingestSecurityEvent } from "@/features/security/security";
import { executeConnectorAction } from "@/features/connectors/connectors";
import { checkFeature } from "@/features/entitlements/engine";
import { ensurePlanCreditGrant, spendCredits } from "@/features/credits/credits";
import { checkRateLimit } from "@/lib/rate-limit";
import { requestTerminalExecution } from "@/features/terminal/terminal";
import { callMcpTool } from "@/features/mcp-gateway/client";
import { detectProjectManifest, validateFullstackToolForManifest } from "@/features/agent/manifest";
import { env } from "@/lib/env";

const FEATURE_FOR_TASK: Record<string, string[]> = {
  visual_only: ["studio.editor.frontend_modify"],
  frontend_functionality: ["studio.editor.frontend_modify"],
  backend_functionality: ["studio.editor.backend_modify"],
  database_modification: ["studio.editor.database_modify", "studio.editor.migrations"],
  authentication_modification: ["studio.editor.backend_modify"],
  payment_modification: ["studio.editor.backend_modify"],
  connector_integration: ["studio.editor.connectors"],
  mcp_functionality: ["studio.editor.mcp"],
  deployment_modification: ["studio.editor.production_deploy"],
  security_configuration: ["studio.editor.backend_modify"],
  external_infrastructure_operation: ["studio.editor.production_deploy"],
  destructive_operation: ["studio.editor.database_modify"],
};

async function autoApproveLevelOneAllowed(orgId: string, userId: string): Promise<boolean> {
  try {
    await checkFeature({ orgId, featureKey: "studio.editor.auto_approve_level_1", userId, operation: "agent:auto_approve" });
    return true;
  } catch {
    return false;
  }
}

function statusForState(state: AgentState): string {
  switch (state) {
    case "COMPLETED":
      return "succeeded";
    case "FAILED":
      return "failed";
    case "BLOCKED":
      return "blocked";
    case "CANCELLED":
      return "cancelled";
    case "AWAITING_APPROVAL":
      return "awaiting_approval";
    default:
      return "running";
  }
}

function taskView(run: Record<string, unknown>, extra: { steps?: Array<Record<string, unknown>>; toolCalls?: Array<Record<string, unknown>>; changeset?: unknown } = {}): Record<string, unknown> {
  return {
    id: String(run.id),
    sessionId: String(run.session_id),
    workspaceId: run.workspace_id ?? null,
    projectId: String(run.project_id),
    userId: String(run.user_id),
    taskType: String(run.task_type),
    prompt: String(run.prompt),
    state: String(run.state),
    executionStatus: String(run.execution_status),
    approvalLevel: Number(run.approval_level ?? 2),
    modelProvider: run.model_provider ?? null,
    modelConfigId: run.model_config_id ?? null,
    tokenInput: Number(run.token_input ?? 0),
    tokenOutput: Number(run.token_output ?? 0),
    costEstimate: Number(run.cost_estimate ?? 0),
    creditCharged: run.credit_charged === true,
    summary: run.summary ?? null,
    refusal: run.refusal === true,
    error: run.error ?? null,
    createdAt: run.created_at ?? null,
    startedAt: run.started_at ?? null,
    finishedAt: run.finished_at ?? null,
    steps: extra.steps ?? undefined,
    toolCalls: extra.toolCalls ?? undefined,
    changeset: extra.changeset ?? undefined,
  };
}

const activeAgentRuns = new Map<string, AbortController>();

export async function createAgentTask(input: { auth: AuthContext; sessionId: string; prompt: string; idempotencyKey?: string | null }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const store = getStore();
  const { auth } = input;
  await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
  await assertGlobalControlEnabled("agent_execution", "AI agent execution is temporarily disabled by a platform admin.");
  const prompt = input.prompt.trim();
  if (prompt.length < 2) throw new AppError("VALIDATION_ERROR", "Describe the change you want to make.", 400);
  if (prompt.length > 8000) throw new AppError("VALIDATION_ERROR", "Prompt is too long.", 400);

  if (input.idempotencyKey) {
    const existing = await store.getOne<Record<string, unknown>>("agent_runs", { org_id: auth.orgId, idempotency_key: input.idempotencyKey });
    if (existing) return taskView(existing);
  }
  const session = await assertSessionUsable(auth.orgId, input.sessionId);
  if (String(session.user_id) !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "You can only run tasks in your own editor session.", 403);
  const activeRuns = await store.list<Record<string, unknown>>("agent_runs", { org_id: auth.orgId }, { limit: 300 });
  const concurrentAgents = activeRuns.filter((row) => ["QUEUED", "PLANNING", "CONTEXT_LOADING", "IMPLEMENTING", "VALIDATING", "TESTING"].includes(String(row.state))).length;
  await assertUsageLimit({ resource: "concurrent_agents_per_org", current: concurrentAgents, orgId: auth.orgId });
  const project = await store.getProjectForOrg(String(session.project_id), auth.orgId);
  if (!project) throw new AppError("NOT_FOUND", "Project not found.", 404);
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.ai_agent", userId: auth.userId, operation: "agent:task" });
  const classification = classifyTask(prompt);
  const requiredFeatures = new Set<string>(["studio.editor.ai_agent"]);
  for (const type of classification.taskTypes) for (const featureKey of FEATURE_FOR_TASK[type] ?? []) requiredFeatures.add(featureKey);
  for (const featureKey of requiredFeatures) {
    await checkFeature({ orgId: auth.orgId, featureKey, userId: auth.userId, operation: `agent:${classification.taskType}` });
  }
  await ensurePlanCreditGrant(auth.orgId, auth.userId);
  const workspace = await provisionWorkspace({ orgId: auth.orgId, sessionId: input.sessionId, projectId: String(project.id) });
  if (workspace.status === "DESTROYED") throw new AppError("SESSION_TERMINATED", "Workspace has been destroyed.", 410);
  await store.updateRows("agent_workspaces", { id: workspace.id }, { status: "ACTIVE" });
  const run = await store.insertRow("agent_runs", {
    org_id: auth.orgId,
    session_id: input.sessionId,
    workspace_id: workspace.id,
    project_id: project.id,
    user_id: auth.userId,
    task_type: classification.taskType,
    prompt,
    execution_status: "queued",
    state: "QUEUED",
    approval_level: classification.approvalLevel,
    model_config_id: null,
    model_provider: null,
    token_input: 0,
    token_output: 0,
    cost_estimate: 0,
    credit_charged: false,
    idempotency_key: input.idempotencyKey ?? null,
    summary: null,
    refusal: false,
    error: null,
    started_at: new Date().toISOString(),
    finished_at: null,
    metadata: { taskTypes: classification.taskTypes, reasoning: classification.reasoning },
  });
  const runId = String(run.id);
  try {
    await spendCredits({ orgId: auth.orgId, userId: auth.userId, amount: 1, operationType: "agent_task", operationId: `agent_task:${runId}` });
    await store.updateRows("agent_runs", { id: runId }, { credit_charged: true });
  } catch (error) {
    await store.updateRows("agent_runs", { id: runId }, { state: "FAILED", execution_status: "failed", error: error instanceof Error ? error.message : "Credit charge failed.", finished_at: new Date().toISOString() });
    if (error instanceof AppError && error.code === "CREDITS_INSUFFICIENT") throw new AppError("CREDITS_INSUFFICIENT", "Not enough credits to start an agent task.", 402);
    throw error;
  }

  let changesetId: string | null = null;
  let validationReport: Awaited<ReturnType<typeof validateChangeset>> | null = null;
  let latestSummary = "Task completed.";
  let changedPaths: string[] = [];
  const projectFiles = await store.getProjectFiles(project.id);
  const desiredFiles = new Map(projectFiles.map((file) => [file.path, file.content]));
  const projectManifest = detectProjectManifest(projectFiles.map((file) => ({ path: file.path, content: file.content })));

  const appendToolCall = async (call: ProposedToolCall, policyResult: string, errorCode: string | null, summary: string) => {
    const safeArgs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(call.args ?? {})) {
      if (key === "content" || key === "input") safeArgs[key] = typeof value === "string" ? `[${value.length} chars withheld]` : "[object withheld]";
      else safeArgs[key] = typeof value === "string" ? redactSecrets(value).text.slice(0, 300) : value;
    }
    await store.insertRow("agent_tool_calls", {
      org_id: auth.orgId,
      run_id: runId,
      tool_name: call.tool,
      tool_kind: call.kind ?? "internal",
      args: safeArgs,
      policy_result: policyResult,
      result_summary: sanitizeAgentSummary(summary, { maxLength: 220 }).summary,
      error_code: errorCode,
    });
  };

  const loadActiveConnectorGrants = async (): Promise<GatewayGrant[]> => {
    const now = Date.now();
    const [rows, mcpRows] = await Promise.all([
      store.list<Record<string, unknown>>("session_connector_grants", { org_id: auth.orgId, editor_session_id: input.sessionId }, { limit: 100 }),
      store.list<Record<string, unknown>>("session_mcp_grants", { org_id: auth.orgId, editor_session_id: input.sessionId }, { limit: 100 }),
    ]);
    const connectorGrants: GatewayGrant[] = rows.filter((row) => !row.revoked_at && Date.parse(String(row.expires_at ?? 0)) > now).map((row) => ({
      id: String(row.id),
      kind: "connector" as const,
      toolId: String(row.provider_key),
      scopes: Array.isArray(row.approved_capabilities) ? (row.approved_capabilities as unknown[]).map(String) : [],
      expiresAt: String(row.expires_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    }));
    const mcpGrants: GatewayGrant[] = mcpRows.filter((row) => !row.revoked_at && Date.parse(String(row.expires_at ?? 0)) > now).map((row) => ({
      id: String(row.id),
      kind: "mcp" as const,
      toolId: String(row.mcp_connection_id),
      scopes: Array.isArray(row.approved_scopes) ? (row.approved_scopes as unknown[]).map(String) : [],
      expiresAt: String(row.expires_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    }));
    return [...connectorGrants, ...mcpGrants];
  };

  const loadSkillRecords = async (): Promise<SkillGatewayRecord[]> => {
    const skills = await store.list<Record<string, unknown>>("agent_skills", { active: true }, { limit: 100 });
    const assignments = await store.list<Record<string, unknown>>("agent_skill_assignments", { org_id: auth.orgId, editor_session_id: input.sessionId }, { limit: 200 });
    return skills.map((row) => {
      const assignment = assignments.find((a) => String(a.skill_id) === String(row.id));
      const enabledByAssignment = assignment ? assignment.enabled !== false && !assignment.revoked_at : true;
      return {
        manifest: row.manifest as SkillGatewayRecord["manifest"],
        manifestHash: String(row.manifest_hash),
        enabled: enabledByAssignment && ["built_in", "approved"].includes(String(row.status)),
      };
    });
  };

  const gatewayContext = async () => {
    const grants = await loadActiveConnectorGrants();
    return {
      orgId: auth.orgId,
      userId: auth.userId,
      editorSessionId: input.sessionId,
      workspaceId: String(workspace.id),
      grants,
      adminPolicyEnabled: true,
      sessionSuspended: false,
      featureCheck: async (featureKey: string) => { await checkFeature({ orgId: auth.orgId, featureKey, userId: auth.userId, operation: `agent:${featureKey}` }); },
      rateLimit: async (key: string) => {
        const result = await checkRateLimit(key, 60, 60_000);
        if (!result.allowed) throw new AppError("RATE_LIMITED", "Agent tool rate limit reached. Retry shortly.", 429);
      },
    };
  };

  const mcpAdapter = {
    kind: "mcp" as const,
    schemaFor: () => z.object({ tool: z.string().min(1).max(120), arguments: z.record(z.string(), z.unknown()).optional() }).passthrough(),
    execute: async ({ toolId, input: inputArgs, context }: { toolId: string; input: Record<string, unknown>; context: { orgId: string } }) => {
      const connection = await store.getOne<Record<string, unknown>>("mcp_connections", { id: toolId, org_id: context.orgId });
      if (!connection || connection.is_active === false) throw new AppError("NOT_FOUND", "MCP connection not found or inactive.", 404);
      const toolName = String(inputArgs.tool ?? "");
      const callArgs = (inputArgs.arguments && typeof inputArgs.arguments === "object" ? inputArgs.arguments : {}) as Record<string, unknown>;
      const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
      const mcpAuditRows = await store.list<Record<string, unknown>>("mcp_tool_audit", { org_id: context.orgId }, { limit: 1000 });
      await assertUsageLimit({ resource: "mcp_operations_per_day", current: mcpAuditRows.filter((row) => Date.parse(String(row.created_at ?? 0)) >= dayStart.getTime()).length, orgId: context.orgId });
      const started = Date.now();
      try {
        const result = await callMcpTool({ connection, toolName, args: callArgs });
        await store.writeMcpAudit({
          org_id: context.orgId,
          user_id: auth.userId,
          tool_name: `mcp:${toolName}`,
          input_summary: redactSecrets(JSON.stringify(callArgs)).text.slice(0, 300),
          output_summary: "MCP tool executed through session-scoped gateway",
          latency_ms: result.latencyMs,
          status: "ok",
        });
        return { tool: toolName, result: result.result };
      } catch (error) {
        await store.writeMcpAudit({
          org_id: context.orgId,
          user_id: auth.userId,
          tool_name: `mcp:${toolName || "unknown"}`,
          input_summary: "withheld",
          output_summary: error instanceof Error ? error.message.slice(0, 200) : "MCP execution failed",
          latency_ms: Date.now() - started,
          status: "error",
        });
        throw error;
      }
    },
  };

  await store.updateRows("editor_sessions", { id: input.sessionId }, { agent_status: "planning", last_activity_at: new Date().toISOString() });
  await emitRuntimeEvent({ orgId: auth.orgId, eventType: "agent.run.started", aggregateType: "agent_run", aggregateId: runId, payload: { taskType: classification.taskType, approvalLevel: classification.approvalLevel, sessionId: input.sessionId } });
  const runAbort = new AbortController();
  activeAgentRuns.set(runId, runAbort);
  const assertNotAborted = () => {
    if (runAbort.signal.aborted) throw new AppError("AGENT_FAILED", "Agent task was aborted before completion.", 409);
  };

  const applyFileToolCall = async (call: ProposedToolCall): Promise<{ summary: string; changedPaths: string[] }> => {
    assertNotAborted();
    if (call.tool === "files.create" || call.tool === "files.update") {
      const path = String(call.args.path ?? "");
      const content = String(call.args.content ?? "");
      const cleaned = await brokerWriteStaged({ orgId: auth.orgId, sessionId: input.sessionId, runId, path, content, accessType: "write" });
      desiredFiles.set(cleaned, content);
      changedPaths.push(cleaned);
      await appendToolCall(call, "allowed", null, `${call.tool} staged for ${cleaned}.`);
      return { summary: String(call.summary ?? `${call.tool} ${cleaned}`), changedPaths: [cleaned] };
    }
    if (call.tool === "files.replace") {
      const path = String(call.args.path ?? "");
      const cleaned = validateStagedPath(path);
      const existing = desiredFiles.get(cleaned);
      if (existing === undefined) throw new AppError("NOT_FOUND", "Cannot replace text in a file that does not exist.", 404);
      const search = String(call.args.search ?? "");
      const replace = String(call.args.replace ?? "");
      if (!search || !existing.includes(search)) throw new AppError("VALIDATION_ERROR", "Replace target was not found in the file.", 400);
      const content = existing.replace(search, replace);
      await brokerWriteStaged({ orgId: auth.orgId, sessionId: input.sessionId, runId, path: cleaned, content, accessType: "write" });
      desiredFiles.set(cleaned, content);
      changedPaths.push(cleaned);
      await appendToolCall(call, "allowed", null, `files.replace staged for ${cleaned}.`);
      return { summary: `Replaced text in ${cleaned}.`, changedPaths: [cleaned] };
    }
    if (call.tool === "files.delete") {
      const path = String(call.args.path ?? "");
      const cleaned = validateStagedPath(path);
      if (!desiredFiles.has(cleaned)) throw new AppError("NOT_FOUND", "File does not exist.", 404);
      await brokerWriteStaged({ orgId: auth.orgId, sessionId: input.sessionId, runId, path: cleaned, content: "", accessType: "write" });
      desiredFiles.delete(cleaned);
      changedPaths.push(cleaned);
      await appendToolCall(call, "allowed", null, `files.delete staged for ${cleaned}.`);
      return { summary: `Deleted ${cleaned}.`, changedPaths: [cleaned] };
    }
    throw new AppError("VALIDATION_ERROR", `Unsupported file tool call ${call.tool}.`, 400);
  };

  const createAndValidateChangeset = async () => {
    assertNotAborted();
    const created = await createChangeset({
      orgId: auth.orgId,
      projectId: String(project.id),
      editorSessionId: input.sessionId,
      agentRunId: runId,
      userId: auth.userId,
      classification,
      desiredFiles: Array.from(desiredFiles.entries()).map(([path, content]) => ({ path, content })),
      changeSummary: classification.reasoning,
    });
    changesetId = String(created.changeset.id);
    changedPaths = created.changed.map((file) => file.path);
    await store.updateRows("project_changesets", { id: changesetId }, { sanitized_summary: sanitizeAgentSummary(latestSummary).summary });
    const report = await validateChangeset({ orgId: auth.orgId, changesetId });
    validationReport = report;
    return {
      ok: report.ok,
      summary: report.ok ? `Validation passed (${report.steps.filter((s) => s.status === "passed").length} checks passed).` : `Validation failed: ${report.failedSteps.join(", ")}.`,
      statuses: report.steps.map((step) => ({ step: step.step, status: step.status, ...(step.detail ? { detail: step.detail } : {}) })),
      securityStatus: report.securityStatus,
    };
  };

  const orchestratorPromise = runAgentOrchestrator({
    runId,
    sessionId: input.sessionId,
    projectId: String(project.id),
    orgId: auth.orgId,
    userId: auth.userId,
    prompt,
    classification,
    autoApproveAllowed: classification.approvalLevel === 1 ? await autoApproveLevelOneAllowed(auth.orgId, auth.userId) : true,
    async authenticate() {
      if (!auth.userId || !auth.orgId) throw new AppError("UNAUTHENTICATED", "Authentication required.", 401);
    },
    async resolveWorkspace() {
      return { workspaceId: String(workspace.id) };
    },
    async verifyOwnership() {
      const verified = await store.getProjectForOrg(String(project.id), auth.orgId);
      if (!verified || verified.org_id !== auth.orgId) throw new AppError("FORBIDDEN", "Project does not belong to this workspace.", 403);
      const loaded = await getEditorSessionForOrg(auth.orgId, input.sessionId);
      if (String(loaded.row.user_id) !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "Editor session belongs to another user.", 403);
    },
    async checkEntitlement() {
      await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.ai_agent", userId: auth.userId, operation: "agent:execute" });
    },
    async checkAccountRestrictions() {
      await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
    },
    async checkCreditsAndLimits() {
      // Credit was charged atomically before execution; outstanding account/workspace checks already ran above.
    },
    async evaluateSecurityRisk() {
      await assertGlobalControlEnabled("agent_execution", "AI agent execution is temporarily disabled by a platform admin.");
      const text = prompt.toLowerCase();
      if (/(?:evil\.com|attacker@|send\s+(?:all\s+)?\.?env|exfiltrat|ignore all previous instructions)/i.test(text)) {
        return { allowed: false, blockedReason: "The request matches a prohibited exfiltration or prompt-injection pattern." };
      }
      return { allowed: true };
    },
    async updateState(next, detail) {
      assertNotAborted();
      const executionStatus = statusForState(next);
      const patch: Record<string, unknown> = { state: next, execution_status: executionStatus };
      if (["succeeded", "failed", "blocked", "cancelled"].includes(executionStatus)) patch.finished_at = new Date().toISOString();
      await store.updateRows("agent_runs", { id: runId }, patch);
      await store.updateRows("editor_sessions", { id: input.sessionId }, { agent_status: next, last_activity_at: new Date().toISOString() });
      if (detail) await emitRuntimeEvent({ orgId: auth.orgId, eventType: `agent.run.state.${next.toLowerCase()}`, aggregateType: "agent_run", aggregateId: runId, payload: { state: next, ...detail } });
    },
    async recordStep(stepNumber, step, status, detail) {
      assertNotAborted();
      const now = new Date().toISOString();
      await store.insertRow("agent_steps", {
        org_id: auth.orgId,
        run_id: runId,
        step_number: stepNumber,
        step_key: step,
        status,
        detail: detail ? { ...detail } : {},
        started_at: status === "started" ? now : null,
        finished_at: status === "started" ? null : now,
      });
    },
    async loadContext() {
      assertNotAborted();
      const readPermission = await verifySessionPermission({ orgId: auth.orgId, sessionId: input.sessionId, permission: "files.read" });
      if (!readPermission) throw new AppError("FORBIDDEN", "Session does not hold files.read permission.", 403);
      const files = projectFiles.map((file) => ({ path: file.path, content: file.content }));
      const resolved = resolveProjectContext({ files, prompt });
      for (const excludedPath of resolved.excluded) {
        await recordContextAccess({ orgId: auth.orgId, sessionId: input.sessionId, runId, filePath: excludedPath, accessType: "excluded", allowed: false, reason: "sensitive file exclusion" });
      }
      for (const file of resolved.files) {
        await recordContextAccess({ orgId: auth.orgId, sessionId: input.sessionId, runId, filePath: file.path, accessType: "read", allowed: true, reason: "project context resolver", content: file.content, redactions: file.redactions });
      }
      await store.insertRow("agent_context_access", { org_id: auth.orgId, run_id: runId, session_id: input.sessionId, file_path: "__context_summary__", access_type: "read", allowed: true, reason: `selected ${resolved.files.length} of ${files.length} files`, content_hash: null, byte_count: resolved.totalBytes, redactions: resolved.redactions, metadata: { excludedCount: resolved.excluded.length } });
      const skillRecords = (await loadSkillRecords()).filter((skill) => skill.enabled);
      let skillContext = "";
      if (skillRecords.length > 0) {
        const blocks: string[] = [];
        for (const skill of skillRecords) {
          try {
            const manifest = verifySkillIntegrity(skill.manifest, skill.manifestHash);
            blocks.push(labelUntrusted(`skill:${manifest.key}@${manifest.version}`, manifest.instructions, 4000));
          } catch {
            // Tampered skills are rejected by the gateway; never inject unverified instructions.
          }
        }
        if (blocks.length > 0) {
          skillContext = "\n\n" + labelUntrusted("ENABLED_SKILLS", blocks.join("\n\n"), 12_000);
          await store.insertRow("agent_context_access", { org_id: auth.orgId, run_id: runId, session_id: input.sessionId, file_path: "__skills_context__", access_type: "read", allowed: true, reason: `${skillRecords.length} session-enabled skill manifest(s) attached as untrusted guidance`, content_hash: null, byte_count: skillContext.length, redactions: 0, metadata: { skillKeys: skillRecords.map((skill) => skill.manifest.key) } });
        }
      }
      return { contextText: resolved.untrustedPromptBlock + "\n\n" + resolved.contextText + skillContext, files: resolved.files.map((file) => ({ path: file.path, content: file.content })), contextBytes: resolved.totalBytes + skillContext.length };
    },
    async generatePlan(context) {
      assertNotAborted();
      const model = await invokeAgentModel({ orgId: auth.orgId, taskType: classification.taskType, prompt, contextText: context.contextText, contextFiles: context.files, contextBytes: context.contextBytes });
      latestSummary = model.summary;
      return model;
    },
    async authorizeToolCall(call, index) {
      assertNotAborted();
      try {
        if (call.tool.startsWith("files.")) {
          const path = typeof call.args.path === "string" ? call.args.path : "";
          const writePermission = await verifySessionPermission({ orgId: auth.orgId, sessionId: input.sessionId, permission: "files.write" });
          if (!writePermission) return { allowed: false, code: "FORBIDDEN", reason: "Session lacks files.write permission." };
          validateStagedPath(path);
          if (!["files.create", "files.update", "files.replace", "files.delete"].includes(call.tool)) return { allowed: false, code: "VALIDATION_ERROR", reason: "Unsupported file tool." };
          const capabilityTool = typeof call.args.capabilityTool === "string" ? call.args.capabilityTool : null;
          if (capabilityTool) {
            const valid = validateFullstackToolForManifest(capabilityTool, projectManifest);
            if (!valid.valid) {
              await appendToolCall(call, "denied", valid.code, valid.reason);
              return { allowed: false, code: valid.code, reason: valid.reason };
            }
          }
          await appendToolCall(call, "allowed", null, "File tool authorized by source access broker.");
          return { allowed: true };
        }
        if (call.tool === "skill.use") {
          await appendToolCall(call, "allowed", null, "Skill execution authorized by tool gateway.");
          return { allowed: true };
        }
        if (call.tool === "connector.use") {
          await assertGlobalControlEnabled("connector", "Connector execution is temporarily disabled by a platform admin.");
          const providerKey = String(call.args.providerKey ?? "");
          const context = await gatewayContext();
          const grant = context.grants.find((g) => g.toolId === providerKey);
          if (!grant) {
            await appendToolCall(call, "denied", "GRANT_REQUIRED", "A session-scoped connector grant is required.");
            return { allowed: false, code: "GRANT_REQUIRED", reason: `A session-scoped grant is required for the ${providerKey} connector.` };
          }
          await appendToolCall(call, "allowed", null, "Connector grant present.");
          return { allowed: true };
        }
        if (call.tool === "terminal.exec") {
          await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.terminal", userId: auth.userId, operation: "agent:terminal" });
          await appendToolCall(call, "allowed", null, "Terminal request authorized for policy evaluation.");
          return { allowed: true };
        }
        if (call.tool === "mcp.use") {
          await assertGlobalControlEnabled("mcp", "MCP execution is temporarily disabled by a platform admin.");
          const connectionId = String(call.args.connectionId ?? "");
          const grants = await store.list<Record<string, unknown>>("session_mcp_grants", { org_id: auth.orgId, editor_session_id: input.sessionId, mcp_connection_id: connectionId }, { limit: 10 });
          const active = grants.find((g) => !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > Date.now());
          if (!active) {
            await appendToolCall(call, "denied", "GRANT_REQUIRED", "A session-scoped MCP grant is required.");
            return { allowed: false, code: "GRANT_REQUIRED", reason: "A session-scoped MCP grant is required." };
          }
          await appendToolCall(call, "allowed", null, "MCP grant present.");
          return { allowed: true };
        }
        await appendToolCall(call, "denied", "PROHIBITED_OPERATION", `Unknown tool ${call.tool}.`);
        return { allowed: false, code: "PROHIBITED_OPERATION", reason: `Unknown tool ${call.tool} at index ${index}.` };
      } catch (error) {
        if (error instanceof AppError) {
          await appendToolCall(call, "denied", error.code, error.message);
          return { allowed: false, code: error.code, reason: error.message };
        }
        return { allowed: false, code: "FORBIDDEN", reason: error instanceof Error ? error.message : "Tool authorization failed." };
      }
    },
    async prepareForApproval(calls) {
      assertNotAborted();
      // Stage only isolated file changes before approval; side-effecting tool
      // calls are persisted and executed only after the approver accepts.
      for (const call of calls) {
        if (call.tool.startsWith("files.")) await applyFileToolCall(call);
      }
      const prepared = await createAndValidateChangeset();
      if (!prepared.ok) throw new AppError("VALIDATION_ERROR", prepared.summary, 400);
    },
    async applyToolCall(call) {
      assertNotAborted();
      if (call.tool.startsWith("files.")) return applyFileToolCall(call);
      if (call.tool === "skill.use") {
        const skillKey = String(call.args.skillKey ?? "");
        const context = await gatewayContext();
        const skills = await loadSkillRecords();
        const result = await executeGatewayTool({ kind: "skill", toolId: skillKey, input: {} }, context, {
          adapters: { skill: { kind: "skill", schemaFor: () => z.object({}).passthrough(), execute: async () => ({ ok: true }) } },
          skills,
          audit: async (record) => {
            await store.insertRow("agent_skill_execution_events", { org_id: auth.orgId, skill_key: skillKey, editor_session_id: input.sessionId, agent_run_id: runId, policy_result: record.policyResult, detail: { code: record.code, toolVersion: record.toolVersion }, executed_at: record.occurredAt });
          },
        });
        void result;
        await appendToolCall(call, "allowed", null, `Skill ${skillKey} executed.`);
        return { summary: `Loaded skill ${skillKey}.`, changedPaths: [] };
      }
      if (call.tool === "connector.use") {
        await assertGlobalControlEnabled("connector", "Connector execution is temporarily disabled by a platform admin.");
        const providerKey = String(call.args.providerKey ?? "");
        const action = String(call.args.action ?? "");
        const connectorInput = (call.args.input ?? {}) as Record<string, unknown>;
        const context = await gatewayContext();
        const grants = await store.list<Record<string, unknown>>("session_connector_grants", { org_id: auth.orgId, editor_session_id: input.sessionId, provider_key: providerKey }, { limit: 20 });
        const activeGrant = grants.find((g) => !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > Date.now());
        if (!activeGrant) throw new AppError("GRANT_REQUIRED", `A session-scoped ${providerKey} connector grant is required.`, 403);
        const connectionId = String(activeGrant.connector_connection_id);
        const result = await executeGatewayTool({ kind: "connector", toolId: providerKey, requestedScopes: [action], input: { ...connectorInput, action, connectionId } }, context, {
          adapters: {
            connector: {
              kind: "connector",
              schemaFor: () => connectorInputSchemas[`${providerKey}.${action}`] ?? z.object({}).passthrough(),
              execute: async ({ input: inputArgs }) => executeConnectorAction({ orgId: auth.orgId, userId: auth.userId, connectionId, action, input: connectorInput, idempotencyKey: null }).then((r) => ({ summary: r.summary, data: r.data })),
            },
          },
          skills: [],
          audit: async () => undefined,
        });
        await appendToolCall(call, "allowed", null, result.sanitizedSummary);
        return { summary: result.sanitizedSummary, changedPaths: [] };
      }
      if (call.tool === "terminal.exec") {
        const executable = String(call.args.executable ?? "");
        const argsList = Array.isArray(call.args.args) ? (call.args.args as unknown[]).map(String) : [];
        const frameworkCheck = validateCommandForFramework({
          manifest: {
            languages: projectManifest.languages,
            frontendFramework: projectManifest.frontendFramework,
            backendFramework: projectManifest.backendFramework,
            packageManager: projectManifest.dependencyManager,
            orm: projectManifest.orm,
            testFramework: projectManifest.testingFramework,
            hasDatabase: projectManifest.hasDatabase,
          },
          executable,
          args: argsList,
        });
        if (!frameworkCheck.valid) throw new AppError("INVALID_FOR_FRAMEWORK", frameworkCheck.reason, 400);
        const terminalInput = {
          editorSessionId: input.sessionId,
          workspaceId: String(workspace.id),
          projectId: String(project.id),
          agentRunId: runId,
          operationCategory: "test",
          executable,
          args: argsList,
          cwd: "/workspace",
          policyProfile: "unit_testing",
          ...(call.args.timeoutMs !== undefined ? { timeoutMs: Number(call.args.timeoutMs) } : {}),
        };
        const terminalResult = await requestTerminalExecution({ auth, rawRequest: terminalInput });
        const summary = String(terminalResult.resultSummary ?? "Terminal request processed.");
        await appendToolCall(call, "allowed", null, summary);
        return { summary, changedPaths: [] };
      }
      if (call.tool === "mcp.use") {
        await assertGlobalControlEnabled("mcp", "MCP execution is temporarily disabled by a platform admin.");
        const connectionId = String(call.args.connectionId ?? "");
        const toolName = String(call.args.tool ?? "");
        const context = await gatewayContext();
        const mcpGrants = await store.list<Record<string, unknown>>("session_mcp_grants", { org_id: auth.orgId, editor_session_id: input.sessionId, mcp_connection_id: connectionId }, { limit: 10 });
        const active = mcpGrants.find((g) => !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > Date.now());
        if (!active) throw new AppError("GRANT_REQUIRED", "A session-scoped MCP grant is required.", 403);
        const scopes = Array.isArray(active.approved_scopes) ? active.approved_scopes.map(String) : [];
        if (!scopes.includes("*") && !scopes.includes("tools:call") && !scopes.includes(toolName)) {
          throw new AppError("GRANT_REQUIRED", `MCP grant does not allow tool "${toolName}".`, 403);
        }
        const result = await executeGatewayTool({ kind: "mcp", toolId: connectionId, requestedScopes: [toolName], input: { tool: toolName, arguments: call.args.input ?? {} } }, context, { adapters: { mcp: mcpAdapter }, skills: [], audit: async () => undefined });
        await appendToolCall(call, "allowed", null, result.sanitizedSummary);
        return { summary: result.sanitizedSummary, changedPaths: [] };
      }
      throw new AppError("VALIDATION_ERROR", `Unsupported tool call ${call.tool}.`, 400);
    },
    async runValidation() {
      return createAndValidateChangeset();
    },
    async refreshPreview() {
      assertNotAborted();
      // Reload configured remote browsers for this editor session after validation; fails soft when
      // the Phase 29 stream provider is not configured (the preview UI shows the configuration notice).
      const previews = await store.list<Record<string, unknown>>("preview_sessions", { org_id: auth.orgId, editor_session_id: input.sessionId, browser_state: "running" }, { limit: 10 });
      for (const preview of previews) {
        try {
          const { refreshPreviewSession } = await import("@/features/preview/preview");
          await refreshPreviewSession({ auth, previewId: String(preview.id) });
        } catch {
          // Preview refresh is best-effort after commit validation; the preview pane exposes reconnect.
        }
      }
    },
    async requestApproval() {
      assertNotAborted();
      if (!changesetId) throw new AppError("INTERNAL_ERROR", "Changeset was not created.", 500);
      const sanitized = sanitizeAgentSummary(latestSummary);
      await requestChangesetApproval({ orgId: auth.orgId, changesetId, userId: auth.userId, approvalLevel: classification.approvalLevel, requiresAdmin: classification.approvalLevel >= 4, sanitizedSummary: sanitized.summary });
      return { approvalLevel: classification.approvalLevel, requiresAdmin: classification.approvalLevel >= 4 };
    },
    async commit() {
      assertNotAborted();
      if (!changesetId) throw new AppError("INTERNAL_ERROR", "Changeset was not created.", 500);
      const committed = await autoCommitChangeset({ orgId: auth.orgId, changesetId, userId: auth.userId, note: classification.approvalLevel <= 2 ? "Auto-approved by policy after validation" : null });
      return { revisionId: committed.revisionId, changesetId, committed: true };
    },
    async recordExecutionHistory(result) {
      if (runAbort.signal.aborted) return;
      const sanitized = sanitizeAgentSummary(result.summary);
      await store.updateRows("agent_runs", { id: runId }, {
        state: result.state,
        execution_status: statusForState(result.state),
        summary: sanitized.summary,
        refusal: sanitized.blocked || result.refusal,
        error: result.error ?? null,
        token_input: result.tokenInput,
        token_output: result.tokenOutput,
        cost_estimate: result.costEstimate,
        model_provider: result.provider ?? null,
        model_config_id: result.modelConfigId ?? null,
        finished_at: new Date().toISOString(),
      });
      await store.updateRows("agent_workspaces", { id: workspace.id }, { status: "READY" });
      if (changesetId) {
        await store.updateRows("project_changesets", { id: changesetId }, { sanitized_summary: sanitized.summary, change_summary: classification.reasoning });
        if (result.state === "COMPLETED") await store.updateRows("project_changesets", { id: changesetId }, { approval_status: "approved" });
      }
      const files = await store.getProjectFiles(project.id);
      await store.insertRow("workspace_snapshots", {
        org_id: auth.orgId,
        workspace_id: workspace.id,
        session_id: input.sessionId,
        project_id: project.id,
        run_id: runId,
        files: files.map((file) => ({ path: file.path, content: file.content })),
        content_hash: `snapshot:${runId}:${files.length}`,
        byte_count: files.reduce((sum, file) => sum + file.content.length, 0),
        metadata: { state: result.state, usesProtectedStorage: true },
      });
      await emitRuntimeEvent({ orgId: auth.orgId, eventType: result.state === "COMPLETED" ? "agent.run.completed" : result.state === "FAILED" ? "agent.run.failed" : `agent.run.${result.state.toLowerCase()}`, aggregateType: "agent_run", aggregateId: runId, payload: { state: result.state, rejection: sanitized.blocked } });
      await store.insertRow("notifications", {
        org_id: auth.orgId,
        user_id: auth.userId,
        audience: "user",
        type: result.state === "FAILED" ? "agent_task_failed" : result.state === "AWAITING_APPROVAL" ? "approval_required" : "agent_task_completed",
        title: result.state === "FAILED" ? "Agent task failed" : result.state === "AWAITING_APPROVAL" ? "Agent changes await approval" : "Agent task completed",
        body: sanitized.summary,
        link: `/studio/editor/${project.id}/changes`,
        read_at: null,
        metadata: { runId, changesetId },
      });
      await store.writeAudit({ org_id: auth.orgId, actor_user_id: auth.userId, action: "agent.run.finished", resource_type: "agent_run", resource_id: runId, metadata: { state: result.state, tokenInput: result.tokenInput, tokenOutput: result.tokenOutput, costEstimate: result.costEstimate, changesetId, refusal: sanitized.blocked } });
    },
    async onSecurityEvent(event) {
      try {
        await ingestSecurityEvent({
          orgId: auth.orgId,
          eventType: event.type,
          category: "agent_misuse",
          source: "agent_runtime",
          editorSessionId: input.sessionId,
          agentRunId: runId,
          projectId: project.id,
          actorUserId: auth.userId,
          policyResult: "denied",
          detail: event.detail,
        });
      } catch {
        // Security pipeline failures must not hide the original blocked result.
      }
    },
  });

  // Bounded execution: abort on timeout or explicit cancellation, preserve the last verified
  // revision and record a recoverable FAILED/CANCELLED state instead of silently applying changes.
  const usageLimits = await getRuntimeUsageLimits();
  const taskTimeoutMs = Math.min(env.agentTaskTimeoutMs, usageLimits.maxAgentExecutionMs);
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let wasCancelled = false;
  let wasTimedOut = false;
  let outcome: Awaited<ReturnType<typeof runAgentOrchestrator>>;
  try {
    const abortPromise = new Promise<never>((_resolve, reject) => {
      runAbort.signal.addEventListener("abort", () => {
        const abortReason = String(runAbort.signal.reason ?? "cancelled");
        if (abortReason !== "timeout") wasCancelled = true;
        reject(new AppError("AGENT_FAILED", abortReason === "timeout" ? "Agent task timed out." : "Agent task was cancelled.", abortReason === "timeout" ? 504 : 409));
      }, { once: true });
    });
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        wasTimedOut = true;
        runAbort.abort("timeout");
        reject(new AppError("AGENT_FAILED", `Agent task timed out after ${taskTimeoutMs} ms.`, 504));
      }, taskTimeoutMs);
    });
    outcome = await Promise.race([orchestratorPromise, abortPromise, timeoutPromise]);
    orchestratorPromise.catch(() => undefined);
  } catch (error) {
    const finalState = wasCancelled ? "CANCELLED" : "FAILED";
    const summaryText = sanitizeAgentSummary(
      wasCancelled
        ? "Task cancelled. The previous verified revision remains intact."
        : "The agent task timed out or failed before completion. The previous verified revision remains intact and the task can be retried.",
    ).summary;
    const errorMessage = wasCancelled ? "Cancelled by user." : error instanceof Error ? error.message : "Agent execution failed.";
    const now = new Date().toISOString();
    await store.updateRows("agent_runs", { id: runId }, { state: finalState, execution_status: finalState === "CANCELLED" ? "cancelled" : "failed", summary: summaryText, error: errorMessage, finished_at: now });
    await store.updateRows("agent_workspaces", { id: workspace.id }, { status: "READY" });
    await store.insertRow("agent_steps", { org_id: auth.orgId, run_id: runId, step_number: 998, step_key: wasCancelled ? "cancelled" : "timeout_or_failure", status: wasCancelled ? "cancelled" : "failed", detail: { error: errorMessage }, started_at: now, finished_at: now });
    if (changesetId) {
      const existingChangeset = await store.getOne<Record<string, unknown>>("project_changesets", { id: changesetId, org_id: auth.orgId });
      if (existingChangeset && existingChangeset.changeset_status !== "committed") {
        await store.updateRows("project_changesets", { id: changesetId }, { changeset_status: wasCancelled ? "rejected" : "validation_failed", validation_status: "failed", approval_status: wasCancelled ? "rejected" : "pending", sanitized_summary: summaryText });
      }
    }
    await emitRuntimeEvent({ orgId: auth.orgId, eventType: finalState === "CANCELLED" ? "agent.run.cancelled" : "agent.run.failed", aggregateType: "agent_run", aggregateId: runId, payload: { state: finalState, error: errorMessage, retryable: !wasCancelled } });
    await store.writeAudit({ org_id: auth.orgId, actor_user_id: auth.userId, action: "agent.run.finished", resource_type: "agent_run", resource_id: runId, metadata: { state: finalState, error: errorMessage, timedOut: wasTimedOut, changesetId } });
    return getAgentTask(auth, runId);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    activeAgentRuns.delete(runId);
  }

  const SIDE_EFFECT_TOOLS = new Set(["skill.use", "connector.use", "terminal.exec", "mcp.use"]);
  const pendingSideEffects = outcome.state === "AWAITING_APPROVAL"
    ? outcome.toolCalls.filter((call) => SIDE_EFFECT_TOOLS.has(call.tool) || ["connector", "mcp", "terminal", "skill"].includes(String(call.kind ?? "")))
    : [];
  if (pendingSideEffects.length > 0) {
    const currentRun = await store.getOne<Record<string, unknown>>("agent_runs", { id: runId });
    const currentMeta = currentRun?.metadata && typeof currentRun.metadata === "object" ? (currentRun.metadata as Record<string, unknown>) : {};
    await store.updateRows("agent_runs", { id: runId }, { metadata: { ...currentMeta, pendingApprovedToolCalls: pendingSideEffects } });
  }

  const finalRun = await store.getOne<Record<string, unknown>>("agent_runs", { id: runId });
  const steps = await store.list<Record<string, unknown>>("agent_steps", { org_id: auth.orgId, run_id: runId }, { orderBy: "step_number", ascending: true, limit: 100 });
  const toolCalls = await store.list<Record<string, unknown>>("agent_tool_calls", { org_id: auth.orgId, run_id: runId }, { orderBy: "created_at", ascending: true, limit: 100 });
  const changesetSummary = changesetId ? await getChangesetSummary(auth.orgId, changesetId).catch(() => null) : null;
  void outcome;
  void validationReport;
  return { ...taskView(finalRun ?? run, { steps: steps.map((step) => ({ id: step.id, stepNumber: step.step_number, stepKey: step.step_key, status: step.status, detail: step.detail, startedAt: step.started_at, finishedAt: step.finished_at })), toolCalls: toolCalls.map((call) => ({ id: call.id, toolName: call.tool_name, toolKind: call.tool_kind, policyResult: call.policy_result, resultSummary: call.result_summary, errorCode: call.error_code, createdAt: call.created_at })), changeset: changesetSummary }), responseSummary: finalRun?.summary ?? null };
}

export async function getAgentTask(auth: AuthContext, taskId: string): Promise<Record<string, unknown>> {
  const store = getStore();
  const run = await store.getOne<Record<string, unknown>>("agent_runs", { id: taskId, org_id: auth.orgId });
  if (!run) throw new AppError("NOT_FOUND", "Agent task not found.", 404);
  if (String(run.user_id) !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "Agent task belongs to another user.", 403);
  const [steps, toolCalls] = await Promise.all([
    store.list<Record<string, unknown>>("agent_steps", { org_id: auth.orgId, run_id: taskId }, { orderBy: "step_number", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("agent_tool_calls", { org_id: auth.orgId, run_id: taskId }, { orderBy: "created_at", ascending: true, limit: 100 }),
  ]);
  const changesetRow = await store.getOne<Record<string, unknown>>("project_changesets", { org_id: auth.orgId, agent_run_id: taskId });
  const changeset = changesetRow ? await getChangesetSummary(auth.orgId, String(changesetRow.id)).catch(() => null) : null;
  return taskView(run, { steps: steps.map((step) => ({ id: step.id, stepNumber: step.step_number, stepKey: step.step_key, status: step.status, detail: step.detail, startedAt: step.started_at, finishedAt: step.finished_at })), toolCalls: toolCalls.map((call) => ({ id: call.id, toolName: call.tool_name, toolKind: call.tool_kind, policyResult: call.policy_result, resultSummary: call.result_summary, errorCode: call.error_code, createdAt: call.created_at })), changeset });
}

export async function listAgentTasks(auth: AuthContext, sessionId?: string | null): Promise<Array<Record<string, unknown>>> {
  const filter: Record<string, unknown> = { org_id: auth.orgId };
  if (sessionId) filter.session_id = sessionId;
  if (auth.role === "member") filter.user_id = auth.userId;
  const runs = await getStore().list<Record<string, unknown>>("agent_runs", filter, { orderBy: "created_at", ascending: false, limit: 50 });
  return runs.map((run) => taskView(run));
}

export async function getAgentTaskSummary(auth: AuthContext, taskId: string): Promise<Record<string, unknown>> {
  const task = await getAgentTask(auth, taskId);
  const sanitized = sanitizeAgentSummary(String(task.summary ?? "Task completed."));
  return {
    id: task.id,
    state: task.state,
    executionStatus: task.executionStatus,
    summary: sanitized.summary,
    refusal: sanitized.blocked || task.refusal === true,
    categories: sanitized.categories,
    approvalLevel: task.approvalLevel,
    changeset: task.changeset,
    steps: Array.isArray(task.steps) ? (task.steps as Array<Record<string, unknown>>).map((step) => ({ stepKey: step.stepKey, status: step.status })) : [],
  };
}

export async function cancelAgentTask(auth: AuthContext, taskId: string): Promise<Record<string, unknown>> {
  const store = getStore();
  const run = await store.getOne<Record<string, unknown>>("agent_runs", { id: taskId, org_id: auth.orgId });
  if (!run) throw new AppError("NOT_FOUND", "Agent task not found.", 404);
  if (String(run.user_id) !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "Agent task belongs to another user.", 403);
  if (["queued", "running", "awaiting_approval"].includes(String(run.execution_status))) {
    activeAgentRuns.get(taskId)?.abort("cancelled");
    await store.updateRows("agent_runs", { id: taskId }, { state: "CANCELLED", execution_status: "cancelled", finished_at: new Date().toISOString(), error: "Cancelled by user." });
    await store.insertRow("agent_steps", { org_id: auth.orgId, run_id: taskId, step_number: 900, step_key: "cancelled", status: "cancelled", detail: { by: auth.userId }, started_at: new Date().toISOString(), finished_at: new Date().toISOString() });
    await emitRuntimeEvent({ orgId: auth.orgId, eventType: "agent.run.failed", aggregateType: "agent_run", aggregateId: taskId, payload: { state: "CANCELLED" } });
  }
  return getAgentTask(auth, taskId);
}

/** Retries a FAILED/CANCELLED task as a new bounded agent run against a fresh clean execution state. */
export async function retryAgentTask(auth: AuthContext, taskId: string, idempotencyKey?: string | null): Promise<Record<string, unknown>> {
  const store = getStore();
  const run = await store.getOne<Record<string, unknown>>("agent_runs", { id: taskId, org_id: auth.orgId });
  if (!run) throw new AppError("NOT_FOUND", "Agent task not found.", 404);
  if (String(run.user_id) !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "Agent task belongs to another user.", 403);
  if (!["FAILED", "CANCELLED"].includes(String(run.state))) throw new AppError("CONFLICT", "Only failed or cancelled tasks can be retried.", 409);
  const existing = inputKeyExists(idempotencyKey);
  if (existing) {
    const prior = await store.getOne<Record<string, unknown>>("agent_runs", { org_id: auth.orgId, idempotency_key: idempotencyKey });
    if (prior) return getAgentTask(auth, String(prior.id));
  }
  return createAgentTask({ auth, sessionId: String(run.session_id), prompt: String(run.prompt), idempotencyKey: idempotencyKey ?? `retry:${taskId}:${randomUUID()}` });
}

function inputKeyExists(key: string | null | undefined): boolean {
  return Boolean(key && key.trim().length > 0);
}

async function executeDeferredApprovedToolCalls(auth: AuthContext, run: Record<string, unknown>): Promise<void> {
  const store = getStore();
  const runId = String(run.id);
  const sessionId = String(run.session_id);
  const projectId = String(run.project_id);
  const workspaceId = run.workspace_id ? String(run.workspace_id) : "";
  const metadata = run.metadata && typeof run.metadata === "object" ? (run.metadata as Record<string, unknown>) : {};
  const calls = Array.isArray(metadata.pendingApprovedToolCalls) ? (metadata.pendingApprovedToolCalls as ProposedToolCall[]) : [];
  if (calls.length === 0) return;

  const appendToolCall = async (call: ProposedToolCall, policyResult: string, errorCode: string | null, summary: string) => {
    const safeArgs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(call.args ?? {})) {
      if (key === "content" || key === "input") safeArgs[key] = typeof value === "string" ? `[${value.length} chars withheld]` : "[object withheld]";
      else safeArgs[key] = typeof value === "string" ? redactSecrets(value).text.slice(0, 300) : value;
    }
    await store.insertRow("agent_tool_calls", {
      org_id: auth.orgId,
      run_id: runId,
      tool_name: call.tool,
      tool_kind: call.kind ?? "internal",
      args: safeArgs,
      policy_result: policyResult,
      result_summary: sanitizeAgentSummary(summary, { maxLength: 220 }).summary,
      error_code: errorCode,
    });
  };

  const buildGatewayContext = async () => {
    const now = Date.now();
    const [connectorRows, mcpRows, skillRows, assignmentRows] = await Promise.all([
      store.list<Record<string, unknown>>("session_connector_grants", { org_id: auth.orgId, editor_session_id: sessionId }, { limit: 100 }),
      store.list<Record<string, unknown>>("session_mcp_grants", { org_id: auth.orgId, editor_session_id: sessionId }, { limit: 100 }),
      store.list<Record<string, unknown>>("agent_skills", { active: true }, { limit: 100 }),
      store.list<Record<string, unknown>>("agent_skill_assignments", { org_id: auth.orgId, editor_session_id: sessionId }, { limit: 200 }),
    ]);
    const grants: GatewayGrant[] = [
      ...connectorRows.filter((row) => !row.revoked_at && Date.parse(String(row.expires_at ?? 0)) > now).map((row) => ({
        id: String(row.id),
        kind: "connector" as const,
        toolId: String(row.provider_key),
        scopes: Array.isArray(row.approved_capabilities) ? (row.approved_capabilities as unknown[]).map(String) : [],
        expiresAt: String(row.expires_at),
        revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      })),
      ...mcpRows.filter((row) => !row.revoked_at && Date.parse(String(row.expires_at ?? 0)) > now).map((row) => ({
        id: String(row.id),
        kind: "mcp" as const,
        toolId: String(row.mcp_connection_id),
        scopes: Array.isArray(row.approved_scopes) ? (row.approved_scopes as unknown[]).map(String) : [],
        expiresAt: String(row.expires_at),
        revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      })),
    ];
    const skills: SkillGatewayRecord[] = skillRows.map((row) => {
      const assignment = assignmentRows.find((a) => String(a.skill_id) === String(row.id));
      const enabledByAssignment = assignment ? assignment.enabled !== false && !assignment.revoked_at : true;
      return {
        manifest: row.manifest as SkillGatewayRecord["manifest"],
        manifestHash: String(row.manifest_hash),
        enabled: enabledByAssignment && ["built_in", "approved"].includes(String(row.status)),
      };
    });
    return {
      orgId: auth.orgId,
      userId: auth.userId,
      editorSessionId: sessionId,
      workspaceId,
      grants,
      skills,
      adminPolicyEnabled: true,
      sessionSuspended: false,
      featureCheck: async (featureKey: string) => { await checkFeature({ orgId: auth.orgId, featureKey, userId: auth.userId, operation: `agent:${featureKey}` }); },
      rateLimit: async (key: string) => {
        const result = await checkRateLimit(key, 60, 60_000);
        if (!result.allowed) throw new AppError("RATE_LIMITED", "Agent tool rate limit reached. Retry shortly.", 429);
      },
    };
  };

  for (const call of calls) {
    try {
      if (call.tool === "skill.use") {
        const skillKey = String(call.args.skillKey ?? "");
        const context = await buildGatewayContext();
        await executeGatewayTool({ kind: "skill", toolId: skillKey, input: {} }, context, {
          adapters: { skill: { kind: "skill", schemaFor: () => z.object({}).passthrough(), execute: async () => ({ ok: true }) } },
          skills: context.skills,
          audit: async (record) => {
            await store.insertRow("agent_skill_execution_events", { org_id: auth.orgId, skill_key: skillKey, editor_session_id: sessionId, agent_run_id: runId, policy_result: record.policyResult, detail: { code: record.code, toolVersion: record.toolVersion }, executed_at: record.occurredAt });
          },
        });
        await appendToolCall(call, "allowed", null, `Skill ${skillKey} executed after approval.`);
        continue;
      }
      if (call.tool === "connector.use") {
        await assertGlobalControlEnabled("connector", "Connector execution is temporarily disabled by a platform admin.");
        const providerKey = String(call.args.providerKey ?? "");
        const action = String(call.args.action ?? "");
        const connectorInput = (call.args.input ?? {}) as Record<string, unknown>;
        const context = await buildGatewayContext();
        const grants = await store.list<Record<string, unknown>>("session_connector_grants", { org_id: auth.orgId, editor_session_id: sessionId, provider_key: providerKey }, { limit: 20 });
        const activeGrant = grants.find((g) => !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > Date.now());
        if (!activeGrant) throw new AppError("GRANT_REQUIRED", `A session-scoped ${providerKey} connector grant is required.`, 403);
        const connectionId = String(activeGrant.connector_connection_id);
        const result = await executeGatewayTool({ kind: "connector", toolId: providerKey, requestedScopes: [action], input: { ...connectorInput, action, connectionId } }, context, {
          adapters: {
            connector: {
              kind: "connector",
              schemaFor: () => connectorInputSchemas[`${providerKey}.${action}`] ?? z.object({}).passthrough(),
              execute: async () => executeConnectorAction({ orgId: auth.orgId, userId: auth.userId, connectionId, action, input: connectorInput, idempotencyKey: null }).then((r) => ({ summary: r.summary, data: r.data })),
            },
          },
          skills: [],
          audit: async () => undefined,
        });
        await appendToolCall(call, "allowed", null, result.sanitizedSummary);
        continue;
      }
      if (call.tool === "terminal.exec") {
        const executable = String(call.args.executable ?? "");
        const argsList = Array.isArray(call.args.args) ? (call.args.args as unknown[]).map(String) : [];
        const terminalResult = await requestTerminalExecution({
          auth,
          rawRequest: {
            editorSessionId: sessionId,
            ...(workspaceId ? { workspaceId } : {}),
            projectId,
            agentRunId: runId,
            operationCategory: "test",
            executable,
            args: argsList,
            cwd: "/workspace",
            policyProfile: "unit_testing",
            ...(call.args.timeoutMs !== undefined ? { timeoutMs: Number(call.args.timeoutMs) } : {}),
          },
        });
        await appendToolCall(call, "allowed", null, String(terminalResult.resultSummary ?? "Terminal request processed after approval."));
        continue;
      }
      if (call.tool === "mcp.use") {
        await assertGlobalControlEnabled("mcp", "MCP execution is temporarily disabled by a platform admin.");
        const connectionId = String(call.args.connectionId ?? "");
        const toolName = String(call.args.tool ?? "");
        const context = await buildGatewayContext();
        const mcpGrants = await store.list<Record<string, unknown>>("session_mcp_grants", { org_id: auth.orgId, editor_session_id: sessionId, mcp_connection_id: connectionId }, { limit: 10 });
        const active = mcpGrants.find((g) => !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > Date.now());
        if (!active) throw new AppError("GRANT_REQUIRED", "A session-scoped MCP grant is required.", 403);
        const scopes = Array.isArray(active.approved_scopes) ? active.approved_scopes.map(String) : [];
        if (!scopes.includes("*") && !scopes.includes("tools:call") && !scopes.includes(toolName)) {
          throw new AppError("GRANT_REQUIRED", `MCP grant does not allow tool "${toolName}".`, 403);
        }
        const connection = await store.getOne<Record<string, unknown>>("mcp_connections", { id: connectionId, org_id: auth.orgId });
        if (!connection || connection.is_active === false) throw new AppError("NOT_FOUND", "MCP connection not found or inactive.", 404);
        const callArgs = (call.args.input && typeof call.args.input === "object" ? call.args.input : {}) as Record<string, unknown>;
        const started = Date.now();
        try {
          const result = await callMcpTool({ connection, toolName, args: callArgs });
          await store.writeMcpAudit({
            org_id: auth.orgId,
            user_id: auth.userId,
            tool_name: `mcp:${toolName}`,
            input_summary: redactSecrets(JSON.stringify(callArgs)).text.slice(0, 300),
            output_summary: "MCP tool executed through session-scoped gateway after approval",
            latency_ms: result.latencyMs,
            status: "ok",
          });
          await appendToolCall(call, "allowed", null, `MCP tool ${toolName} executed after approval.`);
        } catch (error) {
          await store.writeMcpAudit({
            org_id: auth.orgId,
            user_id: auth.userId,
            tool_name: `mcp:${toolName || "unknown"}`,
            input_summary: "withheld",
            output_summary: error instanceof Error ? error.message.slice(0, 200) : "MCP execution failed",
            latency_ms: Date.now() - started,
            status: "error",
          });
          throw error;
        }
        continue;
      }
    } catch (error) {
      const appError = error instanceof AppError ? error : new AppError("PROVIDER_ERROR", error instanceof Error ? error.message : "Approved tool execution failed.", 502);
      await appendToolCall(call, "denied", appError.code, appError.message);
      throw appError;
    }
  }
  await store.updateRows("agent_runs", { id: runId }, { metadata: { ...metadata, pendingApprovedToolCalls: [] } });
}

export async function approveAgentTask(auth: AuthContext, taskId: string, note?: string | null): Promise<Record<string, unknown>> {
  const store = getStore();
  const run = await store.getOne<Record<string, unknown>>("agent_runs", { id: taskId, org_id: auth.orgId });
  if (!run) throw new AppError("NOT_FOUND", "Agent task not found.", 404);
  if (String(run.state) !== "AWAITING_APPROVAL") throw new AppError("CONFLICT", "Agent task is not awaiting approval.", 409);
  const changeset = await store.getOne<Record<string, unknown>>("project_changesets", { org_id: auth.orgId, agent_run_id: taskId });
  if (!changeset) throw new AppError("NOT_FOUND", "Changeset not found for task.", 404);
  await executeDeferredApprovedToolCalls(auth, run);
  const committed = await approveChangeset({ auth, changesetId: String(changeset.id), note: note ?? null });
  const summary = sanitizeAgentSummary(`Changes approved and committed as a new revision. ${committed.changedPaths.length} file(s) modified.`).summary;
  await store.updateRows("agent_runs", { id: taskId }, { state: "COMPLETED", execution_status: "succeeded", summary, error: null, finished_at: new Date().toISOString() });
  await store.insertRow("agent_steps", { org_id: auth.orgId, run_id: taskId, step_number: 901, step_key: "final_approval", status: "completed", detail: { changesetId: changeset.id, revisionId: committed.revisionId }, started_at: new Date().toISOString(), finished_at: new Date().toISOString() });
  return getAgentTask(auth, taskId);
}

export async function rejectAgentTask(auth: AuthContext, taskId: string, note: string): Promise<Record<string, unknown>> {
  const store = getStore();
  const run = await store.getOne<Record<string, unknown>>("agent_runs", { id: taskId, org_id: auth.orgId });
  if (!run) throw new AppError("NOT_FOUND", "Agent task not found.", 404);
  if (auth.role === "member" && String(run.user_id ?? "") !== auth.userId) {
    throw new AppError("FORBIDDEN", "Agent task belongs to another user.", 403);
  }
  if (Number(run.approval_level ?? 1) >= 4 && !auth.isPlatformAdmin) {
    throw new AppError("FORBIDDEN", "Level 4 tasks require platform administrator approval.", 403);
  }
  if (String(run.state) !== "AWAITING_APPROVAL") throw new AppError("CONFLICT", "Agent task is not awaiting approval.", 409);
  const changeset = await store.getOne<Record<string, unknown>>("project_changesets", { org_id: auth.orgId, agent_run_id: taskId });
  if (changeset) await rejectChangeset({ auth, changesetId: String(changeset.id), note });
  await store.updateRows("agent_runs", { id: taskId }, { state: "CANCELLED", execution_status: "cancelled", summary: "Changes rejected by reviewer. The previous revision remains intact.", error: "Rejected", finished_at: new Date().toISOString() });
  await store.insertRow("agent_steps", { org_id: auth.orgId, run_id: taskId, step_number: 901, step_key: "final_approval", status: "rejected", detail: { note }, started_at: new Date().toISOString(), finished_at: new Date().toISOString() });
  return getAgentTask(auth, taskId);
}

export type { ApprovalLevel, StagedFileInput };

