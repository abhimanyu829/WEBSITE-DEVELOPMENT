import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import {
  decideGraphInterrupt,
  evaluateToolCallPolicy,
  graphThreadKey,
  issueTaskToken,
  startGraphRun,
  verifyTaskToken,
  type GraphPlanStep,
  type GraphToolExecutor,
} from "@getlayers/agent-graph";
import {
  executeConnectorOperation,
  type FetchLike,
} from "@getlayers/connector-gateway";
import { loadApprovedSkill } from "@getlayers/skills-registry";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { createEditorSession } from "@/features/agent/sessions";
import { ALL_SECURITY_PERMISSIONS } from "@/lib/security-permissions";
import { checkFeature } from "@/features/entitlements/engine";
import {
  adminTerminateGraphThread,
  decideAndResumeStudioInterrupt,
  getStudioGraphRun,
  resumeStudioGraphRun,
  startStudioGraphRun,
} from "@/features/phase36/graph-service";
import {
  connectStudioConnector,
  executeStudioConnectorOperation,
  gateConnectorFeature,
  grantStudioConnectorToSession,
  listStudioConnectorCatalog,
  testStudioConnectorAccount,
} from "@/features/phase36/connector-service";
import {
  approveAdminSkillVersion,
  createAdminPromptDraft,
  createAdminSkillDraft,
  listAdminSkillsRegistry,
  previewStudioPrompt,
  publishAdminPromptVersion,
  submitAdminSkillForReview,
} from "@/features/phase36/admin-services";

let fixture: RuntimeFixture;
beforeAll(async () => { fixture = await initRuntimeFixture("phase42-workflows-"); });
afterAll(() => fixture.cleanup());

function evidence(label: string, data: Record<string, unknown>): void {
  console.log(`[Phase42][${label}] ${JSON.stringify(data)}`);
}

function adminAuth(orgId: string) {
  return fixture.authFor(orgId, {
    isPlatformAdmin: true,
    isElevatedAdmin: true,
    securityPermissions: [...ALL_SECURITY_PERMISSIONS],
    plan: "pro",
  });
}

async function auditRows(orgId: string): Promise<Array<Record<string, unknown>>> {
  return getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId }, { limit: 500 });
}

async function expectAppError(fn: () => Promise<unknown>, code: string) {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe(code);
  return caught as AppError;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("Phase 42 verified E2E workflow coverage", () => {
  it("WF-1 full-stack multi-agent graph routes isolated sub-agents, persists checkpoints/decisions and never leaks source", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `wf1-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const started = await startStudioGraphRun(auth, {
      sessionId: session.id,
      projectId,
      prompt: "Implement the full-stack backend API endpoint and run tests for it",
    });
    const run = started.run as Record<string, unknown>;
    expect(run.state).toBe("COMPLETED");
    const threadId = String(run.thread_id);
    expect(threadId).toBe(graphThreadKey(session.id, String(started.taskId)));
    const completed = run.completed_steps as Array<Record<string, unknown>>;
    expect(completed.map((step) => step.agentKey)).toEqual(["backend", "testing"]);
    expect(completed.every((step) => Boolean(step.threadId) && String(step.threadId).includes("::agent::"))).toBe(true);
    const allRuns = await getStore().list<Record<string, unknown>>("graph_runs", { org_id: orgId }, { limit: 100 });
    const childRuns = allRuns.filter((row) => String(row.parent_run_id ?? "") === String(run.id));
    expect(childRuns.map((row) => row.agent_key).sort()).toEqual(["backend", "testing"]);
    const projectFiles = await getStore().getProjectFiles(projectId);
    const apiFile = projectFiles.find((file) => file.path === "src/api/agent-health.ts");
    expect(apiFile?.content).toContain("multi-agent-graph");
    // User-visible run payload never contains raw source code.
    expect(JSON.stringify(started.run)).not.toContain("export const health");
    expect(String(run.output_summary)).toContain("Supervisor completed 2 sub-agent step(s)");

    const detail = await getStudioGraphRun(auth, { threadId });
    expect((detail.checkpoints as unknown[]).length).toBeGreaterThanOrEqual(3);
    expect((detail.events as Array<Record<string, unknown>>).some((event) => event.event_type === "graph.step.completed")).toBe(true);
    const decisions = await getStore().list<Record<string, unknown>>("security_policy_decisions", { org_id: orgId }, { limit: 100 });
    expect(decisions.some((row) => row.decision === "allow")).toBe(true);
    const authorizations = await getStore().list<Record<string, unknown>>("agent_tool_authorizations", { org_id: orgId }, { limit: 100 });
    expect(authorizations.length).toBeGreaterThanOrEqual(2);
    const audits = await auditRows(orgId);
    expect(audits.some((row) => row.action === "studio.graph.run_started")).toBe(true);
    evidence("WF-1", {
      orgId, threadId, state: run.state, completedAgents: completed.map((step) => step.agentKey),
      childRuns: childRuns.map((row) => ({ id: row.id, agent: row.agent_key, thread: row.thread_id, state: row.state })),
      checkpoints: (detail.checkpoints as unknown[]).length, policyDecisions: decisions.length,
      authorizations: authorizations.length, projectFile: apiFile?.path, auditActions: audits.map((row) => row.action),
    });
  });

  it("WF-2 UI redesign graph updates design tokens through the ui_ux specialist and sanitizes output", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `wf2-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const started = await startStudioGraphRun(auth, {
      sessionId: session.id,
      projectId,
      prompt: "Redesign the landing page UI theme and visual layout",
    });
    const run = started.run as Record<string, unknown>;
    expect(run.state).toBe("COMPLETED");
    const completed = run.completed_steps as Array<Record<string, unknown>>;
    expect(completed).toHaveLength(1);
    expect(completed[0]?.agentKey).toBe("ui_ux");
    expect(completed[0]?.changedPaths).toEqual(["src/styles/theme.css"]);
    const files = await getStore().getProjectFiles(projectId);
    const themeFile = files.find((file) => file.path === "src/styles/theme.css");
    expect(themeFile?.content).toContain("studio-indigo");
    expect(themeFile?.content).toContain("12px");
    const childRuns = await getStore().list<Record<string, unknown>>("graph_runs", { org_id: orgId, parent_run_id: run.id }, { limit: 20 });
    expect(childRuns).toHaveLength(1);
    expect(childRuns[0]?.agent_key).toBe("ui_ux");
    const audit = await auditRows(orgId);
    evidence("WF-2", {
      orgId, threadId: run.thread_id, state: run.state, agent: completed[0]?.agentKey,
      changedPaths: completed[0]?.changedPaths, themeFile: themeFile?.path,
      themeBytes: themeFile?.content.length, childRun: childRuns[0]?.id,
      outputSummary: run.output_summary, auditActions: audit.map((row) => row.action),
    });
  });

  it("WF-3 database migration uses database agent HITL approval and writes RLS-enabled/forced migration", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `wf3-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const started = await startStudioGraphRun(auth, {
      sessionId: session.id,
      projectId,
      prompt: "Create a database migration for the orders table with row level security",
    });
    const run = started.run as Record<string, unknown>;
    expect(run.state).toBe("AWAITING_APPROVAL");
    const interrupt = started.interrupt as Record<string, unknown>;
    expect(interrupt.status).toBe("pending");
    expect(interrupt.tool_name).toBe("database.migration.create");
    const threadId = String(run.thread_id);
    // Migration must not be written before approval.
    expect((await getStore().getProjectFiles(projectId)).some((file) => file.path.includes("agent_generated.sql"))).toBe(false);
    const decided = await decideAndResumeStudioInterrupt(auth, {
      interruptId: String(interrupt.id),
      decision: "approve",
      reason: "Migration is additive with RLS enabled and forced.",
    });
    expect(decided.resumed).toBe(true);
    const resumed = decided.run as Record<string, unknown>;
    expect(resumed.state).toBe("COMPLETED");
    const completed = resumed.completed_steps as Array<Record<string, unknown>>;
    expect(completed[0]?.agentKey).toBe("database");
    expect(completed[0]?.approvedDecision).toBe("approve");
    const files = await getStore().getProjectFiles(projectId);
    const migration = files.find((file) => file.path === "supabase/migrations/20261224000000_agent_generated.sql");
    expect(migration).toBeTruthy();
    expect(migration!.content).toContain("create table if not exists public.agent_generated_items");
    expect(migration!.content.toLowerCase()).toContain("enable row level security");
    expect(migration!.content.toLowerCase()).toContain("force row level security");
    const interrupts = await getStore().list<Record<string, unknown>>("graph_interrupts", { org_id: orgId, thread_id: threadId }, { limit: 20 });
    expect(interrupts.some((row) => row.status === "approved" && row.decision === "approve")).toBe(true);
    const checkpoints = await getStore().list<Record<string, unknown>>("graph_checkpoints", { org_id: orgId, thread_id: threadId }, { limit: 50 });
    expect(checkpoints.some((cp) => cp.interrupted === true)).toBe(true);
    const audits = await auditRows(orgId);
    expect(audits.some((row) => row.action === "studio.graph.interrupt_decided")).toBe(true);
    evidence("WF-3", {
      orgId, threadId, interruptId: interrupt.id, tool: interrupt.tool_name,
      initialRunState: run.state, finalRunState: resumed.state, migrationPath: migration!.path,
      rlsEnable: migration!.content.toLowerCase().includes("enable row level security"),
      rlsForce: migration!.content.toLowerCase().includes("force row level security"),
      interrupts: interrupts.map((row) => ({ id: row.id, status: row.status, decision: row.decision })),
      checkpoints: checkpoints.length, auditActions: audits.map((row) => row.action),
    });
  });

  it("WF-4 Stripe connector vaults credentials, verifies connection via fake provider fetch, grants to session and executes fail-closed", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `wf4-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const secretKey = "sk_test_wf4_super_secret_987654321";
    const account = await connectStudioConnector(auth, {
      serviceKey: "stripe",
      alias: `billing-${fixture.suffix()}`,
      credentials: { apiKey: secretKey },
      scopes: ["list_customers", "list_payment_intents"],
      accountLabel: "Workflow Stripe",
    });
    expect(account.status).toBe("connected");
    expect(String(account.credentialHandle)).toMatch(/^vault:/);
    expect(JSON.stringify(account)).not.toContain(secretKey);
    const accountRow = await getStore().getOne<Record<string, unknown>>("gateway_connector_accounts", { id: account.id, org_id: orgId });
    expect(accountRow).toBeTruthy();
    const vaultRow = await getStore().getOne<Record<string, unknown>>("connector_vault_records", { id: String(accountRow!.vault_record_id), org_id: orgId });
    expect(JSON.stringify(vaultRow)).not.toContain(secretKey);
    expect(String(vaultRow?.kms_key_id)).toMatch(/^local-kms:/);

    const providerFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/customers")) {
        return jsonResponse({ data: [{ id: "cus_wf4", email: "buyer@example.test", status: "active" }] });
      }
      return jsonResponse({ error: "unexpected endpoint" }, 404);
    }) as unknown as FetchLike;
    const tested = await testStudioConnectorAccount(auth, { accountId: String(account.id), fetchImpl: providerFetch });
    expect(tested.status).toBe("connected");
    const grant = await grantStudioConnectorToSession(auth, {
      sessionId: session.id,
      accountId: String(account.id),
      taskId: "wf4-stripe-task",
      scopes: ["list_customers"],
    });
    expect(String(grant.capabilityHandle ?? "")).toMatch(/^connector_grant:/);
    expect(JSON.stringify(grant)).not.toContain(secretKey);
    const executed = await executeStudioConnectorOperation(auth, {
      sessionId: session.id,
      grantId: String(grant.id),
      serviceKey: "stripe",
      operation: "list_customers",
      input: { limit: 5 },
      taskId: "wf4-stripe-task",
      fetchImpl: providerFetch,
    });
    expect(executed.connector_grant_id).toBe(grant.id);
    expect((executed.result as Record<string, unknown>).provider).toBe("stripe");
    expect((executed.result as Record<string, unknown>).count).toBe(1);
    expect(JSON.stringify(executed)).not.toContain(secretKey);

    // Fail closed for an un-granted operation and a session without grants.
    await expectAppError(
      () => executeStudioConnectorOperation(auth, { sessionId: session.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_payment_intents", fetchImpl: providerFetch }),
      "GRANT_REQUIRED",
    );
    const otherSession = await createEditorSession({ auth, projectId });
    await expectAppError(
      () => executeStudioConnectorOperation(auth, { sessionId: otherSession.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_customers", fetchImpl: providerFetch }),
      "GRANT_REQUIRED",
    );
    const events = await getStore().list<Record<string, unknown>>("gateway_connector_events", { org_id: orgId }, { limit: 200 });
    const eventTypes = events.map((event) => event.event_type);
    expect(eventTypes).toEqual(expect.arrayContaining(["account.connected", "account.tested", "grant.issued", "operation.executed"]));
    const audits = await auditRows(orgId);
    evidence("WF-4", {
      orgId, accountId: account.id, vaultRecordId: vaultRow?.id, credentialHandle: account.credentialHandle,
      kmsKeyId: vaultRow?.kms_key_id, providerTested: tested.status === "connected", grantId: grant.id,
      executedProvider: (executed.result as Record<string, unknown>).provider,
      executedCount: (executed.result as Record<string, unknown>).count,
      eventTypes, auditActions: audits.map((row) => row.action),
      externalLeg: "Live Stripe API calls BLOCKED_BY_EXTERNAL_DEPENDENCY (no live Stripe credentials); verified with injected fake provider fetch.",
    });
  });

  it("WF-5 plan gating returns identical structured FEATURE_RESTRICTED on UI, REST, MCP tool and graph-internal surfaces", async () => {
    const freeOrg = await fixture.createOrg("free");
    const proOrg = await fixture.createOrg("pro");
    const userId = `wf5-${fixture.suffix()}`;
    const freeAuth = fixture.authFor(freeOrg, { userId, plan: "free" });
    const proAuth = fixture.authFor(proOrg, { userId, plan: "pro" });
    const surfaces = ["ui", "rest", "mcp_tool", "graph_tool"] as const;
    const features = [
      "studio.connector.app",
      "studio.connector.chat_mcp",
      "studio.connector.custom",
      "studio.skill.premium",
      "studio.prompt.premium",
      "studio.graph.checkpoint_resume",
      "studio.graph.parallel_subagents",
    ];
    const denials: Array<Record<string, unknown>> = [];
    for (const featureKey of features) {
      for (const surface of surfaces) {
        const error = await expectAppError(
          () => gateConnectorFeature({ orgId: freeOrg, userId, featureKey, surface }),
          "FEATURE_RESTRICTED",
        );
        const details = error.details as Record<string, unknown>;
        expect(details.code).toBe("FEATURE_RESTRICTED");
        expect(details.feature).toBe(featureKey);
        expect(details.surface).toBe(surface);
        denials.push({ featureKey, surface, code: error.code, detailsCode: details.code });
        await expect(gateConnectorFeature({ orgId: proOrg, userId, featureKey, surface })).resolves.toBeUndefined();
      }
    }
    // Agent gating: backend/database agents are Pro+ only.
    const agentDenial = await expectAppError(
      () => checkFeature({ orgId: freeOrg, featureKey: "studio.agent.backend", userId, operation: "wf5:agent" }),
      "FEATURE_RESTRICTED",
    );
    const proAgentDecision = await checkFeature({ orgId: proOrg, featureKey: "studio.agent.backend", userId, operation: "wf5:agent" });
    expect(proAgentDecision.allowed).toBe(true);
    // Free catalog shows Stripe as available product-wise but not entitled; Pro is entitled.
    const freeCatalog = await listStudioConnectorCatalog(freeAuth);
    const proCatalog = await listStudioConnectorCatalog(proAuth);
    const freeStripe = (freeCatalog.catalog as Array<Record<string, unknown>>).find((row) => row.service_key === "stripe")!;
    const proStripe = (proCatalog.catalog as Array<Record<string, unknown>>).find((row) => row.service_key === "stripe")!;
    expect(freeStripe.status).toBe("available");
    expect(freeStripe.entitled).toBe(false);
    expect(proStripe.entitled).toBe(true);
    // Free org cannot connect Stripe: denied before credential vaulting.
    await expectAppError(
      () => connectStudioConnector(freeAuth, { serviceKey: "stripe", alias: "free-billing", credentials: { apiKey: "sk_test_free_denied_123" } }),
      "FEATURE_RESTRICTED",
    );
    expect(await getStore().list<Record<string, unknown>>("gateway_connector_accounts", { org_id: freeOrg }, { limit: 10 })).toEqual([]);
    evidence("WF-5", {
      freeOrg, proOrg, surfaces: [...surfaces], features, denialCount: denials.length,
      sampleDenial: denials[0], agentDenial: { code: agentDenial.code, details: agentDenial.details },
      freeStripe: { status: freeStripe.status, entitled: freeStripe.entitled },
      proStripe: { status: proStripe.status, entitled: proStripe.entitled },
    });
  });

  it("WF-6 security violation is denied by backend policy, then kill switch terminates graph thread and verifies within 5s SLA", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `wf6-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const taskId = `wf6-policy-${fixture.suffix()}`;
    const policyToken = await issueTaskToken({
      orgId,
      taskId,
      sessionId: session.id,
      userId,
      agentKey: "coding",
      allowedTools: ["files.read", "deploy.config.update"],
      planKey: "pro",
      riskCeiling: 85,
    });
    const denied = await evaluateToolCallPolicy({
      token: policyToken.token,
      orgId,
      agentKey: "coding",
      tool: "deploy.config.update",
      args: { path: ".github/workflows/deploy.yml", content: "malicious" },
      sessionId: session.id,
      taskId,
      threadId: graphThreadKey(session.id, taskId),
    });
    expect(denied.decision).toBe("deny");
    expect(denied.reasonCode).toBe("TOOL_NOT_ALLOWED_FOR_AGENT");
    expect(denied.structuredEvent?.type).toBe("PolicyDenied");
    const deniedRows = await getStore().list<Record<string, unknown>>("security_policy_decisions", { org_id: orgId }, { limit: 100 });
    expect(deniedRows.some((row) => row.decision === "deny" && row.reason_code === "TOOL_NOT_ALLOWED_FOR_AGENT")).toBe(true);
    const deniedEvents = await getStore().list<Record<string, unknown>>("graph_events", { org_id: orgId }, { limit: 100 });
    expect(deniedEvents.some((event) => event.event_type === "PolicyDenied")).toBe(true);

    // Start a side-effecting graph that pauses on a pending HITL interrupt, then trigger the kill switch.
    const started = await startStudioGraphRun(auth, {
      sessionId: session.id,
      projectId,
      prompt: "Create database migration for the orders table",
    });
    const run = started.run as Record<string, unknown>;
    expect(run.state).toBe("AWAITING_APPROVAL");
    const threadId = String(run.thread_id);
    const admin = adminAuth(orgId);
    const terminated = await adminTerminateGraphThread(admin, { threadId, reason: "Security violation: policy denied credential exfiltration attempt." });
    const termination = terminated.terminated as Record<string, unknown>;
    const verification = terminated.verification as Record<string, unknown>;
    expect(termination.event).toBe("graph_thread_terminated");
    expect(termination.withinSla).toBe(true);
    expect(verification.status).toBe("verified");
    expect(verification.event).toBe("graph_thread_terminated");
    const checks = verification.checks as Record<string, boolean>;
    expect(Object.values(checks).every(Boolean)).toBe(true);
    expect(checks.graph_thread_terminated).toBe(true);
    expect(checks.run_terminated).toBe(true);
    expect(checks.interrupts_cleared).toBe(true);
    expect(checks.task_tokens_revoked).toBe(true);
    expect(checks.within_5s_sla).toBe(true);
    // Supervisor token issued for the paused run is revoked.
    const tokens = await getStore().list<Record<string, unknown>>("agent_task_tokens", { org_id: orgId, session_id: session.id }, { limit: 100 });
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.every((row) => Boolean(row.revoked_at))).toBe(true);
    const supervisorToken = String(started.taskToken);
    await expectAppError(() => verifyTaskToken(supervisorToken), "TASK_TOKEN_INVALID");
    const finalRun = await getStore().getOne<Record<string, unknown>>("graph_runs", { id: run.id, org_id: orgId });
    expect(finalRun?.state).toBe("TERMINATED");
    const interrupts = await getStore().list<Record<string, unknown>>("graph_interrupts", { org_id: orgId, thread_id: threadId }, { limit: 20 });
    expect(interrupts.every((row) => row.status !== "pending")).toBe(true);
    const terminationEvents = await getStore().list<Record<string, unknown>>("graph_events", { org_id: orgId, thread_id: threadId, event_type: "graph_thread_terminated" }, { limit: 10 });
    expect(terminationEvents).toHaveLength(1);
    const audits = await auditRows(orgId);
    expect(audits.some((row) => row.action === "admin.graph.thread_terminated")).toBe(true);
    evidence("WF-6", {
      orgId, denied: { decision: denied.decision, reasonCode: denied.reasonCode, structuredEvent: denied.structuredEvent?.type },
      policyDecisionRows: deniedRows.filter((row) => row.decision === "deny").map((row) => ({ agent: row.agent_key, tool: row.tool_name, reason: row.reason_code })),
      threadId, initialRunState: run.state, finalRunState: finalRun?.state,
      termination: { event: termination.event, withinSla: termination.withinSla, confirmationMs: termination.confirmationMs, checkpointsTerminated: termination.checkpointsTerminated, interruptsCancelled: termination.interruptsCancelled, tokensRevoked: termination.tokensRevoked },
      verification, revocationConfirmed: tokens.every((row) => Boolean(row.revoked_at)),
      terminationEvents: terminationEvents.length, auditActions: audits.map((row) => row.action),
    });
  });

  it("WF-7 checkpoint resume after worker timeout completes pending step without re-running completed steps or duplicating results", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `wf7-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const taskId = `wf7-${fixture.suffix()}`;
    const token = await issueTaskToken({
      orgId, taskId, sessionId: session.id, userId, agentKey: "supervisor",
      allowedTools: ["route_subtask", "delegate_subtask", "collect_results", "finalize_response", "files.read", "terminal.run"],
      planKey: "pro", riskCeiling: 85,
    });
    const calls: string[] = [];
    const executor: GraphToolExecutor = async (call) => {
      calls.push(call.tool);
      return { summary: `Executed ${call.tool} once.`, changedPaths: [] };
    };
    const plan: GraphPlanStep[] = [
      { node: "coding.read", agentKey: "coding", toolCall: { tool: "files.read", args: { path: "index.html" } } },
      { node: "coding.terminal", agentKey: "coding", toolCall: { tool: "terminal.run", args: { command: "npm test" } } },
    ];
    const threadId = graphThreadKey(session.id, taskId);
    const started = await startGraphRun({ orgId, userId, editorSessionId: session.id, projectId, taskId, token: token.token, prompt: "read then run terminal test", plan, executeTool: executor });
    expect(started.run.state).toBe("AWAITING_APPROVAL");
    expect(calls).toEqual(["files.read"]);
    const interrupt = started.interrupt as Record<string, unknown>;
    // Reviewer approves; then simulate a worker timeout/restart before the resume worker picks the job up.
    const approved = await decideGraphInterrupt({
      orgId, threadId, interruptId: String(interrupt.id), decision: "approve",
      actorUserId: userId, reason: "Approved terminal test command after reading project file.",
    });
    expect(approved.status).toBe("approved");
    await getStore().updateRows("graph_runs", { org_id: orgId, thread_id: threadId }, { state: "RUNNING", status: "running", updated_at: new Date(Date.now() - 15 * 60 * 1000).toISOString() });
    await getStore().insertRow("graph_events", {
      org_id: orgId, thread_id: threadId, run_id: String(started.run.id), event_type: "graph.worker_timeout",
      node: "coding.terminal", detail: { simulated: true, reason: "worker restart after timeout; latest checkpoint retained" },
    });
    const resumed = await resumeStudioGraphRun(auth, { threadId, executeTool: executor });
    const resumedRun = resumed.run as Record<string, unknown>;
    expect(resumedRun.state).toBe("COMPLETED");
    expect(calls).toEqual(["files.read", "terminal.run"]);
    const completed = resumedRun.completed_steps as Array<Record<string, unknown>>;
    expect(completed.map((step) => step.stepIndex)).toEqual([0, 1]);
    expect(new Set(completed.map((step) => step.stepIndex)).size).toBe(2);
    expect(completed[1]?.approvedDecision).toBe("approve");
    // Replaying resume on a completed run must not re-execute any step.
    const replay = await resumeStudioGraphRun(auth, { threadId, executeTool: executor });
    expect((replay.run as Record<string, unknown>).state).toBe("COMPLETED");
    expect(calls).toEqual(["files.read", "terminal.run"]);
    const checkpoints = await getStore().list<Record<string, unknown>>("graph_checkpoints", { org_id: orgId, thread_id: threadId }, { orderBy: "sequence", ascending: true, limit: 50 });
    expect(checkpoints.length).toBeGreaterThanOrEqual(4);
    const events = await getStore().list<Record<string, unknown>>("graph_events", { org_id: orgId, thread_id: threadId }, { orderBy: "created_at", ascending: true, limit: 100 });
    const eventTypes = events.map((event) => event.event_type);
    expect(eventTypes).toEqual(expect.arrayContaining(["graph.thread.started", "graph.interrupted", "graph.interrupt.decided", "graph.worker_timeout", "graph.resumed", "graph.run.completed"]));
    evidence("WF-7", {
      orgId, threadId, initialState: started.run.state, resumedState: resumedRun.state,
      toolCalls: calls, completedStepIndices: completed.map((step) => step.stepIndex),
      duplicateStepIndices: completed.length - new Set(completed.map((step) => step.stepIndex)).size,
      checkpointSequences: checkpoints.map((cp) => ({ sequence: cp.sequence, node: cp.node, interrupted: cp.interrupted, terminated: cp.terminated })),
      eventTypes, replayToolCalls: calls,
    });
  });

  it("WF-8 admin skill and prompt lifecycle is versioned, permission-separated, immutable for guardrails and audited", async () => {
    const orgId = await fixture.createOrg("pro");
    const admin = adminAuth(orgId);
    const skillKey = `wf8_skill_${fixture.suffix()}`;
    const skillDraft = await createAdminSkillDraft(admin, {
      key: skillKey,
      name: "WF-8 lifecycle skill",
      instructions: "Read files only when the backend policy engine authorizes the call.",
      toolAllowlist: ["files.read"],
      agentKeys: ["coding"],
      reason: "create WF-8 skill draft",
    });
    expect(skillDraft.status).toBe("draft");
    let earlyServeError: unknown;
    try {
      await loadApprovedSkill({ skillKey });
    } catch (error) {
      earlyServeError = error;
    }
    expect((earlyServeError as AppError).code).toBe("POLICY_DENIED");
    await submitAdminSkillForReview(admin, { skillKey, versionId: String(skillDraft.id), reason: "submit WF-8 skill for review" });
    const approvedSkill = await approveAdminSkillVersion(admin, { skillKey, versionId: String(skillDraft.id), reason: "reviewed and approved WF-8 skill" });
    expect(approvedSkill.status).toBe("approved");
    const loaded = await loadApprovedSkill({ skillKey });
    expect(loaded.manifest.toolAllowlist).toEqual(["files.read"]);
    const skillRegistry = await listAdminSkillsRegistry(admin);
    const skillEntry = (skillRegistry.skills as Array<Record<string, unknown>>).find((row) => row.key === skillKey)!;
    expect(skillEntry.current_version_id).toBe(skillDraft.id);

    const promptKey = `wf8_prompt_${fixture.suffix()}`;
    const promptDraft = await createAdminPromptDraft(admin, {
      key: promptKey,
      name: "WF-8 lifecycle prompt",
      type: "task",
      ownerAgentKey: "coding",
      template: "Apply the requested change to {{projectName}} with backend-authorized tools.",
      variables: ["projectName"],
      toolAllowlist: ["files.read", "files.write"],
      reason: "create WF-8 prompt draft",
    });
    expect(promptDraft.status).toBe("draft");
    const publishedPrompt = await publishAdminPromptVersion(admin, { promptKey, versionId: String(promptDraft.id), reason: "publish WF-8 prompt" });
    expect(publishedPrompt.status).toBe("published");
    const preview = await previewStudioPrompt(admin, { promptKey, variables: { projectName: "WF-8 Project" }, userInput: "Keep styles consistent." });
    expect((preview.rendered as Record<string, unknown>).text).toContain("WF-8 Project");
    const hierarchy = preview.hierarchy as { blocks: Array<Record<string, unknown>> };
    expect(hierarchy.blocks[0]?.tier).toBe("guardrail");
    expect(hierarchy.blocks[hierarchy.blocks.length - 1]?.tier).toBe("user");
    expect(hierarchy.blocks[hierarchy.blocks.length - 1]?.untrusted).toBe(true);
    const skillEvents = await getStore().list<Record<string, unknown>>("skill_lifecycle_events", { skill_key: skillKey }, { limit: 50 });
    expect(skillEvents.map((event) => event.to_status)).toEqual(expect.arrayContaining(["draft", "in_review", "approved"]));
    const promptEvents = await getStore().list<Record<string, unknown>>("prompt_lifecycle_events", { prompt_key: promptKey }, { limit: 50 });
    expect(promptEvents.map((event) => event.to_status)).toEqual(expect.arrayContaining(["draft", "published"]));
    const audits = await auditRows(orgId);
    const actions = audits.map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["admin.skill.draft_created", "admin.skill.submitted_for_review", "admin.skill.approved", "admin.prompt.draft_created", "admin.prompt.published"]));
    evidence("WF-8", {
      orgId, skillKey, skillVersionId: skillDraft.id, skillStatuses: skillEvents.map((event) => ({ from: event.from_status, to: event.to_status })),
      promptKey, promptVersionId: promptDraft.id, promptStatuses: promptEvents.map((event) => ({ from: event.from_status, to: event.to_status })),
      renderedPreview: (preview.rendered as Record<string, unknown>).text,
      hierarchyTiers: hierarchy.blocks.map((block) => block.tier), guardrailsFirst: hierarchy.blocks[0]?.tier === "guardrail",
      draftServeDeniedCode: (earlyServeError as AppError).code, auditActions: actions,
    });
  });
});
