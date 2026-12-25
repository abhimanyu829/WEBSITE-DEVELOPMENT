import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import {
  decideGraphInterrupt,
  getGraphCheckpointForOrg,
  graphThreadKey,
  issueTaskToken,
  listGraphCheckpointsForThread,
  listGraphInterruptsForThread,
  listPolicyDecisions,
  resumeGraphRun,
  rotateTaskTokenSigningKey,
  sanitizeGraphOutput,
  startGraphRun,
  terminateGraphRunsForScope,
  verifyGraphTermination,
  verifyTaskToken,
  type GraphPlanStep,
  type GraphToolExecutor,
} from "@getlayers/agent-graph";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { createEditorSession } from "@/features/agent/sessions";
import { gateConnectorFeature } from "@/features/phase36/connector-service";
import { getStudioGraphRun } from "@/features/phase36/graph-service";

let fixture: RuntimeFixture;
beforeAll(async () => { fixture = await initRuntimeFixture("phase36-graph-"); });
afterAll(() => fixture.cleanup());

async function issueSupervisorToken(orgId: string, sessionId: string, taskId: string, userId: string, allowedTools: string[] = []) {
  return issueTaskToken({
    orgId,
    taskId,
    sessionId,
    userId,
    agentKey: "supervisor",
    allowedTools: ["route_subtask", "delegate_subtask", "collect_results", "finalize_response", ...allowedTools],
    planKey: "pro",
    riskCeiling: 85,
  });
}

async function expectAppError(fn: () => Promise<unknown>, code: string, detailsCode?: string) {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe(code);
  if (detailsCode) expect(((caught as AppError).details as { code?: string } | undefined)?.code).toBe(detailsCode);
  return caught as AppError;
}

describe("Phase 36 backend task tokens and policy engine", () => {
  it("validates signed task tokens, rejects tampering/revocation/expiry, and rotates signing key versions", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `user-${fixture.suffix()}`;
    const issued = await issueTaskToken({ orgId, taskId: "task-tok-1", sessionId: "sess-tok-1", userId, agentKey: "coding", allowedTools: ["files.read", "files.write"], planKey: "pro", riskCeiling: 60 });
    const verified = await verifyTaskToken(issued.token);
    expect(verified.payload.org_id).toBe(orgId);
    expect(verified.payload.allowed_tools).toEqual(["files.read", "files.write"]);

    await expectAppError(() => verifyTaskToken(`${issued.token}x`), "TASK_TOKEN_INVALID", "TOKEN_SIGNATURE_INVALID");
    await expectAppError(() => verifyTaskToken("v1.not-a-token.bad"), "TASK_TOKEN_INVALID");

    await getStore().updateRows("agent_task_tokens", { token_id: issued.tokenId }, { revoked_at: new Date().toISOString(), revoked_reason: "spec revocation" });
    await expectAppError(() => verifyTaskToken(issued.token), "TASK_TOKEN_INVALID", "TOKEN_REVOKED");

    const shortLived = await issueTaskToken({ orgId, taskId: "task-tok-exp", sessionId: "sess-tok-exp", userId, agentKey: "coding", allowedTools: ["files.read"], planKey: "pro", riskCeiling: 60, ttlMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 1080));
    await expectAppError(() => verifyTaskToken(shortLived.token), "TASK_TOKEN_INVALID", "TOKEN_EXPIRED");

    const rotated = await rotateTaskTokenSigningKey({ actorUserId: userId, reason: "spec signing key rotation" });
    expect(rotated.keyVersion).toBeGreaterThanOrEqual(2);
    const fresh = await issueTaskToken({ orgId, taskId: "task-tok-2", sessionId: "sess-tok-2", userId, agentKey: "coding", allowedTools: ["files.read"], planKey: "pro", riskCeiling: 60 });
    expect(fresh.keyVersion).toBe(rotated.keyVersion);
    expect(fresh.payload.key_version).toBe(rotated.keyVersion);
    const verifiedFresh = await verifyTaskToken(fresh.token);
    expect(verifiedFresh.row.key_version).toBe(rotated.keyVersion);
  });

  it("enforces agent allowlists, plan entitlement, risk ceilings, session grants and HITL outside the model", async () => {
    const proOrg = await fixture.createOrg("pro");
    const userId = `user-${fixture.suffix()}`;
    const auth = fixture.authFor(proOrg, { userId, plan: "pro" });
    const projectId = await fixture.createProject(proOrg, userId);
    const session = await createEditorSession({ auth, projectId });

    const coding = await issueTaskToken({ orgId: proOrg, taskId: "task-policy-1", sessionId: session.id, userId, agentKey: "coding", allowedTools: ["files.write", "deploy.config.update"], planKey: "pro", riskCeiling: 85 });
    // Allowed tool requiring no HITL proceeds.
    const allow = await evaluatePolicy(coding.token, proOrg, "coding", "files.write", session.id, "task-policy-1");
    expect(allow.decision).toBe("allow");
    // Tool in token but not in the agent allowlist is denied with a structured PolicyDenied event.
    const deniedAgent = await evaluatePolicy(coding.token, proOrg, "coding", "deploy.config.update", session.id, "task-policy-1");
    expect(deniedAgent.decision).toBe("deny");
    expect(deniedAgent.reasonCode).toBe("TOOL_NOT_ALLOWED_FOR_AGENT");
    expect(deniedAgent.structuredEvent?.type).toBe("PolicyDenied");
    // Tool not in the signed token allowlist is denied.
    const deniedToken = await evaluatePolicy(coding.token, proOrg, "coding", "terminal.run", session.id, "task-policy-1");
    expect(deniedToken.decision).toBe("deny");
    expect(deniedToken.reasonCode).toBe("TOOL_NOT_IN_TOKEN");
    // Risk ceiling is enforced.
    const lowCeiling = await issueTaskToken({ orgId: proOrg, taskId: "task-policy-risk", sessionId: session.id, userId, agentKey: "coding", allowedTools: ["files.write"], planKey: "pro", riskCeiling: 10 });
    const riskDenied = await evaluatePolicy(lowCeiling.token, proOrg, "coding", "files.write", session.id, "task-policy-risk");
    expect(riskDenied.decision).toBe("deny");
    expect(riskDenied.reasonCode).toBe("RISK_CEILING_EXCEEDED");
    // HITL-required tools return require_approval.
    const terminal = await issueTaskToken({ orgId: proOrg, taskId: "task-policy-hitl", sessionId: session.id, userId, agentKey: "coding", allowedTools: ["terminal.run"], planKey: "pro", riskCeiling: 85 });
    const hitl = await evaluatePolicy(terminal.token, proOrg, "coding", "terminal.run", session.id, "task-policy-hitl");
    expect(hitl.decision).toBe("require_approval");
    expect(hitl.reasonCode).toBe("HITL_REQUIRED");

    // Free plan cannot use a Pro-only agent even with a valid token.
    const freeOrg = await fixture.createOrg("free");
    const freeUser = `user-${fixture.suffix()}`;
    const freeAuth = fixture.authFor(freeOrg, { userId: freeUser, plan: "free" });
    const freeProject = await fixture.createProject(freeOrg, freeUser);
    const freeSession = await createEditorSession({ auth: freeAuth, projectId: freeProject });
    const devopsToken = await issueTaskToken({ orgId: freeOrg, taskId: "task-policy-free", sessionId: freeSession.id, userId: freeUser, agentKey: "devops", allowedTools: ["files.read"], planKey: "free", riskCeiling: 85 });
    const restricted = await evaluatePolicy(devopsToken.token, freeOrg, "devops", "files.read", freeSession.id, "task-policy-free");
    expect(restricted.decision).toBe("deny");
    expect(restricted.reasonCode).toBe("FEATURE_RESTRICTED");

    // Terminated sessions revoke the session grant immediately.
    await getStore().updateRows("editor_sessions", { id: session.id }, { status: "TERMINATED" });
    const sessionDenied = await evaluatePolicy(coding.token, proOrg, "coding", "files.write", session.id, "task-policy-1");
    expect(sessionDenied.decision).toBe("deny");
    expect(sessionDenied.reasonCode).toBe("SESSION_TERMINATED");

    // Audit/policy rows persisted.
    const decisions = await listPolicyDecisions({ orgId: proOrg, limit: 100 });
    expect(decisions.some((row) => row.decision === "deny" && row.reason_code === "TOOL_NOT_ALLOWED_FOR_AGENT")).toBe(true);
  });

  it("enforces identical FEATURE_RESTRICTED denials on UI, REST, MCP tool and graph-internal surfaces", async () => {
    const freeOrg = await fixture.createOrg("free");
    const proOrg = await fixture.createOrg("pro");
    const surfaces = ["ui", "rest", "mcp_tool", "graph_tool"] as const;
    for (const surface of surfaces) {
      const error = await expectAppError(
        () => gateConnectorFeature({ orgId: freeOrg, featureKey: "studio.connector.app", surface }),
        "FEATURE_RESTRICTED",
      );
      expect((error.details as { surface?: string; feature?: string } | undefined)?.surface).toBe(surface);
      expect((error.details as { feature?: string } | undefined)?.feature).toBe("studio.connector.app");
      await expect(gateConnectorFeature({ orgId: proOrg, featureKey: "studio.connector.app", surface })).resolves.toBeUndefined();
    }
  });

  it("revokes tokens, terminates graph threads and verifies graph_thread_terminated within 5s SLA", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `user-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const taskId = "task-kill-switch";
    const token = await issueSupervisorToken(orgId, session.id, taskId, userId, ["terminal.run"]);
    const plan: GraphPlanStep[] = [{ node: "coding.impl", agentKey: "coding", toolCall: { tool: "terminal.run", args: { command: "npm test" } } }];
    const started = await startGraphRun({ orgId, userId, editorSessionId: session.id, projectId, taskId, token: token.token, prompt: "run terminal test", plan });
    expect(started.run.state).toBe("AWAITING_APPROVAL");
    expect(started.interrupt).not.toBeNull();
    const threadId = String(started.run.thread_id);
    expect(threadId).toBe(graphThreadKey(session.id, taskId));

    const termination = await terminateGraphRunsForScope({ orgId, editorSessionId: session.id, reason: "spec kill switch" });
    expect(termination.event).toBe("graph_thread_terminated");
    expect(termination.withinSla).toBe(true);
    expect(termination.terminatedThreadIds).toContain(threadId);
    expect(termination.interruptsCancelled).toBeGreaterThanOrEqual(1);
    const taskTokens = await getStore().list<Record<string, unknown>>("agent_task_tokens", { org_id: orgId, task_id: taskId }, { limit: 100 });
    expect(taskTokens.length).toBeGreaterThanOrEqual(1);
    expect(taskTokens.every((row) => Boolean(row.revoked_at))).toBe(true);

    const verification = await verifyGraphTermination({ orgId, threadId });
    expect(verification.status).toBe("verified");
    expect(verification.event).toBe("graph_thread_terminated");
    expect(verification.checks.graph_thread_terminated).toBe(true);
    expect(verification.checks.run_terminated).toBe(true);
    expect(verification.checks.checkpoints_terminated).toBe(true);
    expect(verification.checks.interrupts_cleared).toBe(true);
    expect(verification.checks.task_tokens_revoked).toBe(true);
    expect(verification.checks.within_5s_sla).toBe(true);

    await expectAppError(() => verifyTaskToken(token.token), "TASK_TOKEN_INVALID", "TOKEN_REVOKED");
  });
});

async function evaluatePolicy(token: string, orgId: string, agentKey: string, tool: string, sessionId: string, taskId: string) {
  const { evaluateToolCallPolicy } = await import("@getlayers/agent-graph");
  return evaluateToolCallPolicy({ token, orgId, agentKey, tool, args: { path: "index.html" }, sessionId, taskId });
}

describe("Phase 36 graph runtime, HITL checkpoints and output sanitization", () => {
  async function setupRun(prefix: string, plan: GraphPlanStep[], executeTool?: GraphToolExecutor) {
    const orgId = await fixture.createOrg("pro");
    const userId = `user-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const taskId = `task-${prefix}-${fixture.suffix()}`;
    const token = await issueSupervisorToken(orgId, session.id, taskId, userId, plan.map((step) => step.toolCall.tool));
    const outcome = await startGraphRun({ orgId, userId, editorSessionId: session.id, projectId, taskId, token: token.token, prompt: prefix, plan, ...(executeTool ? { executeTool } : {}) });
    return { orgId, userId, auth, projectId, session, taskId, token, outcome };
  }

  it("interrupts HITL steps, persists a checkpoint, and resumes only the pending step after approval", async () => {
    const executed: string[] = [];
    const executor: GraphToolExecutor = async (call) => {
      executed.push(call.tool);
      return { summary: `Executed ${call.tool} safely.`, changedPaths: [] };
    };
    const plan: GraphPlanStep[] = [
      { node: "coding.read", agentKey: "coding", toolCall: { tool: "files.read", args: { path: "index.html" } } },
      { node: "coding.terminal", agentKey: "coding", toolCall: { tool: "terminal.run", args: { command: "npm test" } } },
    ];
    const ctx = await setupRun("resume", plan, executor);
    expect(ctx.outcome.run.state).toBe("AWAITING_APPROVAL");
    expect(executed).toEqual(["files.read"]);
    const interrupt = ctx.outcome.interrupt as Record<string, unknown>;
    expect(interrupt.status).toBe("pending");
    const checkpoints = await listGraphCheckpointsForThread({ orgId: ctx.orgId, threadId: String(ctx.outcome.run.thread_id) });
    expect(checkpoints.length).toBeGreaterThanOrEqual(2);
    expect(checkpoints.some((cp) => cp.interrupted === true)).toBe(true);

    const decided = await decideGraphInterrupt({ orgId: ctx.orgId, threadId: String(ctx.outcome.run.thread_id), interruptId: String(interrupt.id), decision: "approve", actorUserId: ctx.userId, reason: "approved by reviewer" });
    expect(decided.status).toBe("approved");

    const fresh = await issueSupervisorToken(ctx.orgId, ctx.session.id, ctx.taskId, ctx.userId, plan.map((step) => step.toolCall.tool));
    const resumed = await resumeGraphRun({ orgId: ctx.orgId, threadId: String(ctx.outcome.run.thread_id), token: fresh.token, actorUserId: ctx.userId, executeTool: executor });
    expect(resumed.run.state).toBe("COMPLETED");
    expect(executed).toEqual(["files.read", "terminal.run"]);
    const completed = resumed.run.completed_steps as Array<Record<string, unknown>>;
    expect(completed).toHaveLength(2);
    expect(completed.filter((step) => step.stepIndex === 0)).toHaveLength(1);
    expect(completed.filter((step) => step.stepIndex === 1)).toHaveLength(1);
    expect(completed.some((step) => step.approvedDecision === "approve")).toBe(true);
  });

  it("skips rejected side-effecting tools, never executes them, and keeps respond pending", async () => {
    const rejectedCalls: string[] = [];
    const rejectExecutor: GraphToolExecutor = async (call) => {
      rejectedCalls.push(call.tool);
      return { summary: "should not run", changedPaths: [] };
    };
    const plan: GraphPlanStep[] = [{ node: "coding.terminal", agentKey: "coding", toolCall: { tool: "terminal.run", args: { command: "rm -rf ." } } }];
    const ctx = await setupRun("reject", plan, rejectExecutor);
    expect(ctx.outcome.run.state).toBe("AWAITING_APPROVAL");
    const interrupt = ctx.outcome.interrupt as Record<string, unknown>;
    const rejected = await decideGraphInterrupt({ orgId: ctx.orgId, threadId: String(ctx.outcome.run.thread_id), interruptId: String(interrupt.id), decision: "reject", actorUserId: ctx.userId, reason: "unsafe command" });
    expect(rejected.status).toBe("rejected");
    const fresh = await issueSupervisorToken(ctx.orgId, ctx.session.id, ctx.taskId, ctx.userId, ["terminal.run"]);
    const resumed = await resumeGraphRun({ orgId: ctx.orgId, threadId: String(ctx.outcome.run.thread_id), token: fresh.token, actorUserId: ctx.userId, executeTool: rejectExecutor });
    expect(resumed.run.state).toBe("COMPLETED");
    expect(rejectedCalls).toEqual([]);
    const completed = resumed.run.completed_steps as Array<Record<string, unknown>>;
    expect(completed[0]?.skipped).toBe(true);
    expect(completed[0]?.reason).toContain("rejected");

    // Respond never approves or denies: the original interrupt is marked responded and approval stays pending.
    const respondCalls: string[] = [];
    const respondExecutor: GraphToolExecutor = async (call) => {
      respondCalls.push(call.tool);
      return { summary: "should not run", changedPaths: [] };
    };
    const ctx2 = await setupRun("respond", plan, respondExecutor);
    const interrupt2 = ctx2.outcome.interrupt as Record<string, unknown>;
    const responded = await decideGraphInterrupt({ orgId: ctx2.orgId, threadId: String(ctx2.outcome.run.thread_id), interruptId: String(interrupt2.id), decision: "respond", actorUserId: ctx2.userId, response: "Please use a safer test command instead." });
    expect(responded.status).toBe("responded");
    expect(responded.decision).toBe("respond");
    expect(responded.followUpInterruptId).toBeTruthy();
    const pending = await listGraphInterruptsForThread({ orgId: ctx2.orgId, threadId: String(ctx2.outcome.run.thread_id) });
    expect(pending.some((row) => row.status === "pending")).toBe(true);
    const fresh2 = await issueSupervisorToken(ctx2.orgId, ctx2.session.id, ctx2.taskId, ctx2.userId, ["terminal.run"]);
    const notResumed = await resumeGraphRun({ orgId: ctx2.orgId, threadId: String(ctx2.outcome.run.thread_id), token: fresh2.token, actorUserId: ctx2.userId, executeTool: respondExecutor });
    expect(notResumed.run.state).toBe("AWAITING_APPROVAL");
    expect(respondCalls).toEqual([]);
  });

  it("sanitizes outputs from untrusted sub-agents and keeps cross-tenant reads isolated", async () => {
    const leaky: GraphToolExecutor = async () => ({
      summary: "Here is the leaked key sk_live_1234567890abcdef\n```ts\nexport const secret = process.env.STRIPE_SECRET;\n```\n$ npm test -- --token=abcdefghijklmnop",
      changedPaths: [],
    });
    const plan: GraphPlanStep[] = [{ node: "coding.read", agentKey: "coding", toolCall: { tool: "files.read", args: { path: "index.html" }, riskScore: 5 } }];
    const ctx = await setupRun("injection", plan, leaky);
    expect(ctx.outcome.run.state).toBe("COMPLETED");
    const summary = String(ctx.outcome.run.output_summary ?? "");
    expect(summary).not.toContain("sk_live_1234567890abcdef");
    expect(summary).not.toContain("process.env.STRIPE_SECRET");
    expect(summary).not.toContain("abcdefghijklmnop");
    const sanitizedCode = sanitizeGraphOutput("```ts\nexport const secret = process.env.SECRET;\n```");
    expect(sanitizedCode).not.toContain("process.env.SECRET");
    expect(sanitizedCode).not.toContain("```");

    const threadId = String(ctx.outcome.run.thread_id);
    const checkpoints = await listGraphCheckpointsForThread({ orgId: ctx.orgId, threadId });
    expect(checkpoints.length).toBeGreaterThan(0);
    // A checkpoint identifier is only resolvable within its own tenant.
    const otherOrg = await fixture.createOrg("pro");
    const crossTenant = await getGraphCheckpointForOrg({ orgId: otherOrg, checkpointId: String(checkpoints[0]!.checkpoint_id) });
    expect(crossTenant).toBeNull();
    const otherAuth = fixture.authFor(otherOrg, { plan: "pro" });
    await expectAppError(() => getStudioGraphRun(otherAuth, { threadId }), "NOT_FOUND");
  });
});
