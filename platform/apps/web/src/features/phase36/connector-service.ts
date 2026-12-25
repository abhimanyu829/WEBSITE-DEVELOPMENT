import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import {
  CONNECTOR_FEATURES,
  connectConnectorAccount,
  consumeOAuthState,
  createCustomConnector,
  createCustomMcpServer,
  createOAuthState,
  executeConnectorOperation,
  getConnectorCatalogEntry,
  grantConnectorToSession,
  listConnectorAccounts,
  listConnectorGrants,
  listCustomConnectors,
  listCustomMcpServers,
  listMcpRegistry,
  listVaultKeyMetadata,
  revokeAccountGrants,
  revokeConnectorGrant,
  listConnectorCatalog,
  testConnectorAccount,
  type ConnectorAdapter,
  type CustomConnectorOperation,
  type FetchLike,
  type GatewayCredential,
} from "@getlayers/connector-gateway";
import { checkFeature } from "@/features/entitlements/engine";
import { auditSecurity, requireReason, requireSecurityPermission } from "@/features/security/guard";
import { hasSecurityPermission, type SecurityPermission } from "@/lib/security-permissions";
import { ensurePhase36Seeds, } from "./bootstrap";
import { getPlanMatrixRow, normalizePlanMatrixKey, type PlanMatrixRow } from "@getlayers/agent-graph";
import { resolveSessionScope } from "./graph-service";

function featureAssert(auth: { orgId: string; userId?: string | null }): (featureKey: string) => Promise<void> {
  return async (featureKey: string) => {
    await checkFeature({ orgId: auth.orgId, featureKey, ...(auth.userId ? { userId: auth.userId } : {}), operation: "connector:gate" });
  };
}

/** Shared 4-surface gate (UI, REST, MCP tool, graph-internal) producing FEATURE_RESTRICTED. */
export async function gateConnectorFeature(input: { orgId: string; userId?: string | null; featureKey: string; surface: "ui" | "rest" | "mcp_tool" | "graph_tool" }): Promise<void> {
  try {
    await checkFeature({ orgId: input.orgId, featureKey: input.featureKey, ...(input.userId ? { userId: input.userId } : {}), operation: `surface:${input.surface}` });
  } catch (error) {
    if (error instanceof AppError && error.code === "FEATURE_RESTRICTED") {
      const details = (error.details ?? {}) as Record<string, unknown>;
      throw new AppError("FEATURE_RESTRICTED", error.message, 403, { ...details, code: "FEATURE_RESTRICTED", feature: input.featureKey, surface: input.surface });
    }
    throw error;
  }
}

export async function listStudioConnectorCatalog(auth: AuthContext): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  const rows = await listConnectorCatalog();
  const decisions: Record<string, boolean> = {};
  for (const key of Object.values(CONNECTOR_FEATURES)) {
    try {
      await gateConnectorFeature({ orgId: auth.orgId, userId: auth.userId, featureKey: key, surface: "ui" });
      decisions[key] = true;
    } catch {
      decisions[key] = false;
    }
  }
  const view = rows.map((row) => ({ ...row, entitled: decisions[String(row.required_feature_key)] === true, connectable: row.status === "available" && row.adapter_available === true }));
  return { catalog: view, features: decisions };
}

async function assertConnectorLimit(orgId: string, matrix: PlanMatrixRow, serviceKey: string): Promise<void> {
  const catalog = await getConnectorCatalogEntry(serviceKey);
  if (!catalog) throw new AppError("CONNECTOR_NOT_CONFIGURED", `Unknown connector "${serviceKey}".`, 503);
  const kind = String(catalog.kind ?? "app");
  const limit = kind === "chat_mcp" ? matrix.chat_connector_limit : kind === "custom" ? matrix.custom_connector_limit : matrix.app_connector_limit;
  if (limit === 0) throw new AppError("FEATURE_RESTRICTED", `${serviceKey} connectors are not included on the current plan.`, 403, { code: "FEATURE_RESTRICTED", feature: catalog.required_feature_key, currentPlan: matrix.plan_key });
  if (limit > 0) {
    const [existing, allCatalog] = await Promise.all([listConnectorAccounts(orgId), listConnectorCatalog()]);
    const kindByKey = new Map(allCatalog.map((row) => [String(row.service_key), String(row.kind ?? "app")]));
    const active = existing.filter((account) => account.status !== "revoked");
    const kindCount = active.filter((account) => (kindByKey.get(String(account.service_key)) ?? "app") === kind).length;
    if (kindCount >= limit) throw new AppError("FEATURE_RESTRICTED", `Plan allows at most ${limit} ${kind} connector account(s).`, 403, { code: "FEATURE_RESTRICTED", feature: catalog.required_feature_key, currentPlan: matrix.plan_key, limit });
  }
}

export async function connectStudioConnector(auth: AuthContext, input: { serviceKey: string; alias: string; authType?: string; credentials: GatewayCredential; scopes?: string[]; accountLabel?: string }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  const catalog = await getConnectorCatalogEntry(input.serviceKey);
  if (!catalog) throw new AppError("CONNECTOR_NOT_CONFIGURED", `Unknown connector "${input.serviceKey}".`, 503);
  await gateConnectorFeature({ orgId: auth.orgId, userId: auth.userId, featureKey: String(catalog.required_feature_key), surface: "ui" });
  const matrix = await getPlanMatrixRow(String((await getStore().requireOrg(auth.orgId)).plan ?? "free"));
  await assertConnectorLimit(auth.orgId, matrix, input.serviceKey);
  const account = await connectConnectorAccount({
    orgId: auth.orgId,
    actorUserId: auth.userId,
    serviceKey: input.serviceKey,
    alias: input.alias,
    ...(input.authType ? { authType: input.authType } : {}),
    credentials: input.credentials,
    ...(input.scopes ? { scopes: input.scopes } : {}),
    ...(input.accountLabel ? { accountLabel: input.accountLabel } : {}),
    assertFeature: featureAssert(auth),
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.connector.account_connected", targetType: "gateway_connector_account", targetId: String(account.id ?? ""), metadata: { serviceKey: input.serviceKey, alias: input.alias, credentialHandle: account.credentialHandle ?? null } });
  return account;
}

export async function testStudioConnectorAccount(auth: AuthContext, input: { accountId: string; fetchImpl?: FetchLike }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  return testConnectorAccount({ orgId: auth.orgId, accountId: input.accountId, actorUserId: auth.userId, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) });
}

export async function grantStudioConnectorToSession(auth: AuthContext, input: { sessionId: string; accountId: string; taskId?: string | null; scopes?: string[]; expiresAt?: string }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  await resolveSessionScope(auth, input.sessionId);
  const account = await getStore().getOne<Record<string, unknown>>("gateway_connector_accounts", { id: input.accountId, org_id: auth.orgId });
  if (!account) throw new AppError("NOT_FOUND", "Connector account not found.", 404);
  const catalog = await getConnectorCatalogEntry(String(account.service_key));
  if (catalog) await gateConnectorFeature({ orgId: auth.orgId, userId: auth.userId, featureKey: String(catalog.required_feature_key), surface: "ui" });
  const grant = await grantConnectorToSession({
    orgId: auth.orgId,
    editorSessionId: input.sessionId,
    ...(input.taskId ? { taskId: input.taskId } : {}),
    accountId: input.accountId,
    ...(input.scopes ? { scopes: input.scopes } : {}),
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    actorUserId: auth.userId,
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.connector.grant_issued", targetType: "gateway_connector_grant", targetId: String(grant.id ?? ""), metadata: { serviceKey: account.service_key, sessionId: input.sessionId } });
  return grant;
}

export async function executeStudioConnectorOperation(auth: AuthContext, input: { sessionId: string; grantId: string; serviceKey: string; operation: string; input?: Record<string, unknown>; taskId?: string | null; fetchImpl?: FetchLike }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  await resolveSessionScope(auth, input.sessionId);
  const catalog = await getConnectorCatalogEntry(input.serviceKey);
  if (!catalog) throw new AppError("CONNECTOR_NOT_CONFIGURED", `Unknown connector "${input.serviceKey}".`, 503);
  await gateConnectorFeature({ orgId: auth.orgId, userId: auth.userId, featureKey: String(catalog.required_feature_key), surface: "rest" });
  const result = await executeConnectorOperation({
    orgId: auth.orgId,
    editorSessionId: input.sessionId,
    grantId: input.grantId,
    serviceKey: input.serviceKey,
    operation: input.operation,
    ...(input.input ? { input: input.input } : {}),
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    actorUserId: auth.userId,
    assertFeature: featureAssert(auth),
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.connector.operation_executed", targetType: "gateway_connector_grant", targetId: input.grantId, metadata: { serviceKey: input.serviceKey, operation: input.operation } });
  return { ...result, capabilityHandle: result.connector_grant_id };
}

export async function listStudioConnectorState(auth: AuthContext, sessionId: string): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  await resolveSessionScope(auth, sessionId);
  const [accounts, grants] = await Promise.all([listConnectorAccounts(auth.orgId), listConnectorGrants({ orgId: auth.orgId, editorSessionId: sessionId })]);
  return { accounts, grants };
}

export async function revokeStudioConnectorGrant(auth: AuthContext, input: { grantId: string; reason: string }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "revoke a connector grant");
  const grant = await getStore().getOne<Record<string, unknown>>("gateway_connector_grants", { id: input.grantId, org_id: auth.orgId });
  if (!grant) throw new AppError("NOT_FOUND", "Connector grant not found.", 404);
  if (grant.editor_session_id && auth.role === "member") {
    await resolveSessionScope(auth, String(grant.editor_session_id));
  }
  const revoked = await revokeConnectorGrant({ orgId: auth.orgId, grantId: input.grantId, actorUserId: auth.userId, reason });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.connector.grant_revoked", targetType: "gateway_connector_grant", targetId: input.grantId, reason, metadata: { serviceKey: grant.service_key } });
  return revoked;
}

export async function startStudioOAuthConnect(auth: AuthContext, input: { serviceKey: string; alias: string; redirectUri?: string | null }): Promise<{ state: string; expiresAt: string }> {
  await ensurePhase36Seeds();
  const catalog = await getConnectorCatalogEntry(input.serviceKey);
  if (!catalog) throw new AppError("CONNECTOR_NOT_CONFIGURED", `Unknown connector "${input.serviceKey}".`, 503);
  await gateConnectorFeature({ orgId: auth.orgId, userId: auth.userId, featureKey: String(catalog.required_feature_key), surface: "ui" });
  return createOAuthState({ orgId: auth.orgId, userId: auth.userId, serviceKey: input.serviceKey, alias: input.alias, ...(input.redirectUri ? { redirectUri: input.redirectUri } : {}) });
}

export async function completeStudioOAuthConnect(auth: AuthContext, input: { state: string; serviceKey: string; alias: string }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  const consumed = await consumeOAuthState({ state: input.state, orgId: auth.orgId, userId: auth.userId, serviceKey: input.serviceKey, alias: input.alias });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.connector.oauth_state_consumed", targetType: "connector_oauth_state", targetId: String(consumed.id ?? ""), metadata: { serviceKey: input.serviceKey } });
  return consumed;
}

/* ----------------------------- Admin surfaces ----------------------------- */

export async function listAdminPlanPolicies(auth: AuthContext): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.policy.manage");
  await ensurePhase36Seeds();
  const store = getStore();
  const [matrix, featureDefinitions, policies, flags] = await Promise.all([
    store.list<Record<string, unknown>>("studio_plan_matrix", {}, { orderBy: "plan_key", ascending: true, limit: 50 }),
    store.list<Record<string, unknown>>("feature_definitions", {}, { orderBy: "feature_key", ascending: true, limit: 300 }),
    store.list<Record<string, unknown>>("feature_plan_policies", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("feature_flags", {}, { limit: 100 }),
  ]);
  return {
    matrix: matrix.length > 0 ? matrix : await Promise.all(["free", "starter", "pro", "business", "enterprise"].map((key) => getPlanMatrixRow(key))),
    features: featureDefinitions.filter((row) => String(row.feature_key ?? "").startsWith("studio.")),
    policies: policies.filter((row) => String(row.feature_key ?? "").startsWith("studio.")),
    featureFlags: flags,
    alias: { plus: "business" },
  };
}

export async function updateAdminPlanPolicy(auth: AuthContext, input: { planKey: string; reason: string; updates: Record<string, unknown> }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.policy.manage");
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "update studio plan policy");
  const store = getStore();
  const planKey = normalizePlanMatrixKey(input.planKey);
  const existing = await store.getOne<Record<string, unknown>>("studio_plan_matrix", { plan_key: planKey });
  if (!existing) throw new AppError("NOT_FOUND", "Plan matrix row not found.", 404);
  const allowedFields = ["display_name", "alias", "agent_access", "premium_skills", "premium_prompts", "app_connector_limit", "chat_connector_limit", "custom_connector_limit", "chat_connectors_enabled", "custom_connectors_enabled", "max_iterations_per_task", "max_concurrent_agents", "graph_checkpoint_resume", "graph_parallel_subagents", "active"];
  const patch: Record<string, unknown> = { updated_by: auth.userId, updated_at: new Date().toISOString() };
  for (const [key, value] of Object.entries(input.updates)) if (allowedFields.includes(key)) patch[key] = value;
  const updated = (await store.updateRows("studio_plan_matrix", { id: existing.id }, patch))[0] ?? existing;
  // Propagate matrix flags to feature flags/policies so all evaluation surfaces stay consistent.
  const propagation: Array<[string, boolean]> = [
    ["studio.graph.checkpoint_resume", updated.graph_checkpoint_resume === true],
    ["studio.graph.parallel_subagents", updated.graph_parallel_subagents === true],
    ["studio.skill.premium", updated.premium_skills === true],
    ["studio.prompt.premium", updated.premium_prompts === true],
    ["studio.connector.chat_mcp", updated.chat_connectors_enabled === true],
    ["studio.connector.custom", updated.custom_connectors_enabled === true],
  ];
  for (const [featureKey, enabled] of propagation) {
    const policy = await store.getOne<Record<string, unknown>>("feature_plan_policies", { feature_key: featureKey, plan_key: planKey });
    if (policy) await store.updateRows("feature_plan_policies", { id: policy.id }, { enabled });
  }
  if (input.updates["studio.graph.enabled"] !== undefined) {
    const flagValue = Boolean(input.updates["studio.graph.enabled"]);
    const flag = await store.getOne<Record<string, unknown>>("feature_flags", { key: "studio.graph.enabled" });
    if (flag) await store.updateRows("feature_flags", { id: flag.id }, { enabled: flagValue });
    else await store.insertRow("feature_flags", { key: "studio.graph.enabled", enabled: flagValue, description: "Multi-agent graph runtime" });
    const { invalidateFeaturePolicyCache } = await import("@getlayers/db");
    invalidateFeaturePolicyCache();
  }
  await store.insertRow("configuration_change_events", { key: `studio_plan_matrix:${planKey}`, before: existing, after: updated, actor_user_id: auth.userId });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.studio_plan_policy_updated", targetType: "studio_plan_matrix", targetId: planKey, reason, metadata: { updates: patch } });
  const { invalidateFeaturePolicyCache } = await import("@getlayers/db");
  invalidateFeaturePolicyCache();
  return updated;
}

export async function getAdminConnectorOps(auth: AuthContext): Promise<Record<string, unknown>> {
  await requireSecurityPermission("security.policy.manage");
  await ensurePhase36Seeds();
  const store = getStore();
  const [catalog, accounts, custom, customMcp, mcpRegistry, keyMetadata, events] = await Promise.all([
    listConnectorCatalog(),
    listConnectorAccounts(auth.orgId),
    listCustomConnectors(auth.orgId),
    listCustomMcpServers(auth.orgId),
    listMcpRegistry(),
    listVaultKeyMetadata(),
    store.list<Record<string, unknown>>("gateway_connector_events", { org_id: auth.orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  return { catalog, accounts, customConnectors: custom, customMcpServers: customMcp, mcpRegistry, keyMetadata, events, vault: { kmsKeyId: keyMetadata[0]?.kms_key_id ?? null, keyVersions: keyMetadata.map((row) => row.key_version) } };
}

export async function adminCreateCustomConnector(auth: AuthContext, input: { key: string; name: string; baseUrl: string; authType?: string; operations: CustomConnectorOperation[]; allowedHosts?: string[]; reason: string }): Promise<Record<string, unknown>> {
  if (!hasSecurityPermission(auth, "connector.policy.manage")) throw new AppError("FORBIDDEN", "connector.policy.manage permission is required.", 403);
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "create a custom connector");
  const created = await createCustomConnector({
    orgId: auth.orgId,
    actorUserId: auth.userId,
    key: input.key,
    name: input.name,
    baseUrl: input.baseUrl,
    ...(input.authType ? { authType: input.authType } : {}),
    operations: input.operations,
    ...(input.allowedHosts ? { allowedHosts: input.allowedHosts } : {}),
    assertFeature: featureAssert(auth),
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.connector.custom_created", targetType: "custom_connector_definition", targetId: String(created.id ?? input.key), reason, metadata: { key: input.key } });
  return created;
}

export async function adminCreateCustomMcp(auth: AuthContext, input: { key: string; name: string; serverUrl: string; transport?: string; authType?: string; tools?: string[]; reason: string }): Promise<Record<string, unknown>> {
  if (!hasSecurityPermission(auth, "mcp.policy.manage")) throw new AppError("FORBIDDEN", "mcp.policy.manage permission is required.", 403);
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "create a custom MCP server");
  const created = await createCustomMcpServer({
    orgId: auth.orgId,
    actorUserId: auth.userId,
    key: input.key,
    name: input.name,
    serverUrl: input.serverUrl,
    ...(input.transport ? { transport: input.transport } : {}),
    ...(input.authType ? { authType: input.authType } : {}),
    ...(input.tools ? { tools: input.tools } : {}),
    assertFeature: featureAssert(auth),
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.mcp.custom_server_created", targetType: "custom_mcp_server", targetId: String(created.id ?? input.key), reason, metadata: { key: input.key, status: created.status } });
  return created;
}

export async function adminRevokeConnectorAccountGrants(auth: AuthContext, input: { accountId: string; reason: string }): Promise<Record<string, unknown>> {
  if (!hasSecurityPermission(auth, "connector.policy.manage")) throw new AppError("FORBIDDEN", "connector.policy.manage permission is required.", 403);
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "revoke connector account grants");
  const count = await revokeAccountGrants({ orgId: auth.orgId, accountId: input.accountId, actorUserId: auth.userId, reason });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.connector.account_grants_revoked", targetType: "gateway_connector_account", targetId: input.accountId, reason, metadata: { count } });
  return { accountId: input.accountId, revokedGrants: count };
}

export type { ConnectorAdapter, SecurityPermission };
