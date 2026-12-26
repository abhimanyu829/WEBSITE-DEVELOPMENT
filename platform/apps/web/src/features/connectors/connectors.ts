import { createHash, randomBytes } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError, type JsonObject } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import {
  ConnectorError,
  ConnectorVault,
  assertRateLimit,
  buildOAuthAuthorizeUrl,
  exchangeOAuthCode,
  getAdapter,
  oauthConfigStatus,
  verifyConnectorWebhook,
  type ConnectorCredentials,
  type EncryptedCredential,
} from "@getlayers/connectors";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { recordActivity } from "@/features/activity/activity";
import { checkFeature } from "@/features/entitlements/engine";
import { assertGlobalControlEnabled, assertUsageLimit } from "@/features/security/guard";

export interface ConnectorProviderView {
  key: string;
  name: string;
  category: string;
  description: string;
  authMethods: string[];
  capabilities: string[];
  requiredScopes: string[];
  planAvailability: string[];
  status: string;
  docsUrl: string;
  adapterAvailable: boolean;
  oauthConfigured: boolean;
  actions: string[];
}

export async function listConnectorProviders(): Promise<ConnectorProviderView[]> {
  await ensureExtensionSeed();
  const rows = await getStore().list<Record<string, unknown>>("connector_providers", {}, { orderBy: "name", ascending: true, limit: 200 });
  return rows.map((row) => {
    const key = String(row.key);
    const adapter = getAdapter(key);
    const adapterAvailable = Boolean(adapter && adapter.actions.length > 0);
    return {
      key,
      name: String(row.name ?? key),
      category: String(row.category ?? "Other"),
      description: String(row.description ?? ""),
      authMethods: Array.isArray(row.auth_methods) ? row.auth_methods.map(String) : [],
      capabilities: Array.isArray(row.capabilities) ? row.capabilities.map(String) : [],
      requiredScopes: Array.isArray(row.required_scopes) ? row.required_scopes.map(String) : [],
      planAvailability: Array.isArray(row.plan_availability) ? row.plan_availability.map(String) : [],
      // Never show active without a real adapter that implements auth, testConnection and actions.
      status: adapterAvailable ? "active" : "coming_soon",
      docsUrl: String(row.docs_url ?? ""),
      adapterAvailable,
      oauthConfigured: oauthConfigStatus(key).configured,
      actions: adapter ? adapter.actions : [],
    };
  });
}

function connectionView(row: Record<string, unknown>, providerName: string): Record<string, unknown> {
  return {
    id: row.id,
    providerKey: row.provider_key,
    providerName,
    scope: row.user_id ? "user" : "workspace",
    status: row.status,
    externalAccountId: row.external_account_id ?? null,
    externalEmail: row.external_email ?? null,
    scopes: row.scopes ?? [],
    lastTestedAt: row.last_tested_at ?? null,
    metadata: row.metadata ?? null,
    createdAt: row.created_at,
  };
}

export async function listConnectorConnections(
  orgId: string,
  options: { userId?: string | null; includeAllUsers?: boolean } = {},
): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const store = getStore();
  const [allUserRows, workspaceRows, providers] = await Promise.all([
    store.list<Record<string, unknown>>("user_connector_connections", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("workspace_connector_connections", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("connector_providers", {}, { limit: 200 }),
  ]);
  const userRows = options.includeAllUsers
    ? allUserRows
    : options.userId
      ? allUserRows.filter((row) => String(row.user_id ?? "") === options.userId)
      : [];
  const names = new Map(providers.map((p) => [String(p.key), String(p.name ?? p.key)]));
  return [
    ...userRows.map((row) => connectionView(row, names.get(String(row.provider_key)) ?? String(row.provider_key))),
    ...workspaceRows.map((row) => connectionView(row, names.get(String(row.provider_key)) ?? String(row.provider_key))),
  ];
}

function assertConnectionAccess(connection: Record<string, unknown>, userId: string | null, adminOverride = false): void {
  if (adminOverride) return;
  const ownerId = connection.user_id == null ? null : String(connection.user_id);
  if (ownerId && ownerId !== String(userId ?? "")) {
    throw new AppError("FORBIDDEN", "This connection belongs to another user.", 403, { code: "CONNECTION_OWNER_MISMATCH" });
  }
  if (!ownerId && !userId) {
    throw new AppError("FORBIDDEN", "Authentication is required to use this connection.", 403);
  }
}

function resolveVault(): ConnectorVault {
  try {
    return new ConnectorVault();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("CONNECTOR_NOT_CONFIGURED", "Credential vault is not configured. Set CONNECTOR_VAULT_KEY.", 503);
  }
}

function serializeCredentials(credentials: ConnectorCredentials): string {
  return JSON.stringify(credentials);
}

function deserializeCredentials(raw: string): ConnectorCredentials {
  try {
    const parsed = JSON.parse(raw) as ConnectorCredentials;
    if (!parsed || typeof parsed !== "object") throw new Error("invalid");
    return parsed;
  } catch {
    throw new AppError("CONNECTOR_AUTH_REQUIRED", "Stored credential is malformed. Reconnect this integration.", 401);
  }
}

async function storeCredentialReference(input: { orgId: string; connectionId: string; providerKey: string; credentials: ConnectorCredentials }): Promise<string> {
  const vault = resolveVault();
  const aad = `connector:${input.orgId}:${input.connectionId}:${input.providerKey}`;
  const encrypted: EncryptedCredential = vault.encrypt(serializeCredentials(input.credentials), aad);
  const ref = await getStore().insertRow("connector_credential_references", {
    org_id: input.orgId,
    connection_id: input.connectionId,
    provider_key: input.providerKey,
    key_id: encrypted.keyId,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    auth_tag: encrypted.authTag,
    scope: "workspace",
  });
  return String(ref.id);
}

async function loadCredentials(orgId: string, connectionId: string): Promise<ConnectorCredentials> {
  const store = getStore();
  const ref = await store.getOne<Record<string, unknown>>("connector_credential_references", { org_id: orgId, connection_id: connectionId });
  if (!ref) throw new AppError("CONNECTOR_AUTH_REQUIRED", "No stored credential exists for this connection. Reconnect it.", 401);
  const vault = resolveVault();
  const plaintext = vault.decrypt({
    keyId: String(ref.key_id),
    ciphertext: String(ref.ciphertext),
    iv: String(ref.iv),
    authTag: String(ref.auth_tag),
    algorithm: "aes-256-gcm",
  }, `connector:${orgId}:${connectionId}:${String(ref.provider_key)}`);
  return deserializeCredentials(plaintext);
}

async function assertActiveProvider(providerKey: string): Promise<NonNullable<ReturnType<typeof getAdapter>>> {
  const adapter = getAdapter(providerKey);
  if (!adapter || adapter.actions.length === 0) {
    throw new AppError("CONNECTOR_NOT_CONFIGURED", `${providerKey} is not yet available. It is listed as coming soon.`, 503);
  }
  const providerRow = await getStore().getOne<Record<string, unknown>>("connector_providers", { key: providerKey });
  if (providerRow && providerRow.status !== "active") {
    throw new AppError("CONNECTOR_NOT_CONFIGURED", `${providerKey} is currently ${String(providerRow.status)}.`, 503);
  }
  return adapter;
}

export async function connectWithApiKey(input: {
  orgId: string;
  userId: string | null;
  providerKey: string;
  apiKey: string;
  extra?: Record<string, string>;
  label?: string;
}): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  await assertGlobalControlEnabled("connector", "Connector connections are temporarily disabled by a platform admin.");
  await checkFeature({ orgId: input.orgId, featureKey: "connectors", userId: input.userId });
  const adapter = await assertActiveProvider(input.providerKey);
  if (!input.apiKey.trim()) throw new AppError("VALIDATION_ERROR", "API key is required.", 400);
  if (input.providerKey === "supabase") {
    const projectUrl = input.extra?.projectUrl?.trim();
    if (!projectUrl || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(projectUrl.replace(/\/$/, ""))) {
      throw new AppError("VALIDATION_ERROR", "Supabase connections require extra.projectUrl set to your https://<ref>.supabase.co project URL.", 400);
    }
  }
  const credentials: ConnectorCredentials = { apiKey: input.apiKey.trim(), ...(input.extra ? { extra: input.extra } : {}) };
  let test: { ok: boolean; account?: string; email?: string; detail: string };
  try {
    test = await adapter.testConnection(credentials);
  } catch (error) {
    const message = error instanceof AppError ? error.message : error instanceof Error ? error.message : "Connection test failed.";
    throw new AppError(error instanceof AppError ? error.code : "PROVIDER_ERROR", message, error instanceof AppError ? error.status : 502);
  }
  if (!test.ok) throw new AppError("CONNECTOR_AUTH_REQUIRED", test.detail || "Provider rejected the credential.", 401);
  const store = getStore();
  const connection = await store.insertRow("user_connector_connections", {
    org_id: input.orgId,
    user_id: input.userId,
    provider_key: input.providerKey,
    external_account_id: test.account ?? null,
    external_email: test.email ?? null,
    status: "connected",
    scopes: adapter.metadata.requiredScopes,
    metadata: { label: input.label ?? null, authMethod: "api_key", testDetail: test.detail },
    last_tested_at: new Date().toISOString(),
  });
  await storeCredentialReference({ orgId: input.orgId, connectionId: String(connection.id), providerKey: input.providerKey, credentials });
  await store.insertRow("connector_health_checks", { provider_key: input.providerKey, connection_id: connection.id, status: "healthy", latency_ms: 0, error: null });
  await store.insertRow("connector_execution_events", {
    org_id: input.orgId,
    connection_id: connection.id,
    provider_key: input.providerKey,
    action_key: "connect",
    status: "connected",
    latency_ms: 0,
    metadata: { testDetail: test.detail },
  });
  await store.writeAudit({
    org_id: input.orgId,
    actor_user_id: input.userId,
    action: "connector.connected",
    resource_type: "connector_connection",
    resource_id: String(connection.id),
    metadata: { providerKey: input.providerKey, account: test.account ?? null },
  });
  await recordActivity({ orgId: input.orgId, userId: input.userId, eventType: "integration_connected", entityType: "connector_connection", entityId: String(connection.id), metadata: { providerKey: input.providerKey } });
  return connectionView(connection, adapter.metadata.name);
}

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export async function startConnectorOAuth(input: { orgId: string; userId: string | null; providerKey: string; redirectUri: string }): Promise<{ authorizeUrl: string; state: string }> {
  await ensureExtensionSeed();
  await assertGlobalControlEnabled("connector", "Connector connections are temporarily disabled by a platform admin.");
  await checkFeature({ orgId: input.orgId, featureKey: "connectors", userId: input.userId });
  await assertActiveProvider(input.providerKey);
  const status = oauthConfigStatus(input.providerKey);
  if (!status.configured) throw new AppError("CONNECTOR_NOT_CONFIGURED", `OAuth for ${input.providerKey} is not configured. Add ${status.missing.join(", ")}.`, 503);
  const state = randomBytes(24).toString("base64url");
  const stateHash = createHash("sha256").update(state).digest("hex");
  const { verifier, challenge } = pkcePair();
  const authorizeUrl = buildOAuthAuthorizeUrl({ providerKey: input.providerKey, state, codeChallenge: challenge, redirectUri: input.redirectUri });
  const vault = resolveVault();
  const encryptedVerifier = JSON.stringify(vault.encrypt(verifier, `oauth:${stateHash}:${input.providerKey}`));
  await getStore().insertRow("connector_oauth_states", {
    org_id: input.orgId,
    user_id: input.userId,
    provider_key: input.providerKey,
    state: stateHash,
    code_verifier: encryptedVerifier,
    redirect_uri: input.redirectUri,
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  return { authorizeUrl, state };
}

export async function completeConnectorOAuth(input: { state: string; code: string; redirectUri: string; expectedOrgId?: string | null; expectedUserId?: string | null }): Promise<{ connectionId: string; providerKey: string; orgId: string }> {
  await ensureExtensionSeed();
  const store = getStore();
  await assertGlobalControlEnabled("connector", "Connector connections are temporarily disabled by a platform admin.");
  if (input.expectedOrgId) {
    await checkFeature({ orgId: input.expectedOrgId, featureKey: "connectors", userId: input.expectedUserId ?? null });
  }
  const stateHash = createHash("sha256").update(input.state).digest("hex");
  const stateRow = await store.getOne<Record<string, unknown>>("connector_oauth_states", { state: stateHash });
  if (!stateRow) throw new AppError("VALIDATION_ERROR", "OAuth state is invalid, already used, or has expired. Start the connection again.", 400);
  if (input.expectedOrgId && String(stateRow.org_id) !== input.expectedOrgId) {
    throw new AppError("FORBIDDEN", "OAuth state does not belong to this workspace.", 403);
  }
  if (input.expectedUserId && stateRow.user_id && String(stateRow.user_id) !== input.expectedUserId) {
    throw new AppError("FORBIDDEN", "OAuth state does not belong to this user.", 403);
  }
  if (stateRow.expires_at && Date.parse(String(stateRow.expires_at)) <= Date.now()) {
    await store.deleteRows("connector_oauth_states", { id: stateRow.id });
    throw new AppError("VALIDATION_ERROR", "OAuth state has expired. Start the connection again.", 400);
  }
  const providerKey = String(stateRow.provider_key);
  const adapter = await assertActiveProvider(providerKey);
  if (String(stateRow.redirect_uri) !== input.redirectUri) throw new AppError("VALIDATION_ERROR", "OAuth redirect URI mismatch.", 400);
  // Atomic single-use consume BEFORE the asynchronous token exchange (no replay window).
  const consumed = await store.deleteRows("connector_oauth_states", { id: stateRow.id, state: stateHash });
  if (consumed < 1) throw new AppError("VALIDATION_ERROR", "OAuth state was already used. Start the connection again.", 400);
  let codeVerifier = "";
  try {
    const encrypted = JSON.parse(String(stateRow.code_verifier ?? "")) as EncryptedCredential;
    codeVerifier = resolveVault().decrypt(encrypted, `oauth:${stateHash}:${providerKey}`);
  } catch {
    throw new AppError("CONNECTOR_AUTH_REQUIRED", "OAuth PKCE verifier could not be decrypted. Start the connection again.", 400);
  }
  const exchanged = await exchangeOAuthCode({ providerKey, code: input.code, codeVerifier, redirectUri: input.redirectUri });
  const credentials: ConnectorCredentials = { accessToken: exchanged.accessToken, ...(exchanged.refreshToken ? { refreshToken: exchanged.refreshToken } : {}) };
  const test = await adapter.testConnection(credentials);
  if (!test.ok) throw new AppError("CONNECTOR_AUTH_REQUIRED", test.detail || "Provider rejected the OAuth token.", 401);
  const connection = await store.insertRow("user_connector_connections", {
    org_id: String(stateRow.org_id),
    user_id: stateRow.user_id ?? null,
    provider_key: providerKey,
    external_account_id: test.account ?? null,
    external_email: test.email ?? null,
    status: "connected",
    scopes: exchanged.scopes.length > 0 ? exchanged.scopes : adapter.metadata.requiredScopes,
    metadata: { authMethod: "oauth", testDetail: test.detail },
    last_tested_at: new Date().toISOString(),
  });
  await storeCredentialReference({ orgId: String(stateRow.org_id), connectionId: String(connection.id), providerKey, credentials });
  await store.deleteRows("connector_oauth_states", { id: stateRow.id });
  await store.insertRow("connector_health_checks", { provider_key: providerKey, connection_id: connection.id, status: "healthy", latency_ms: 0, error: null });
  await store.writeAudit({
    org_id: String(stateRow.org_id),
    actor_user_id: typeof stateRow.user_id === "string" ? stateRow.user_id : null,
    action: "connector.connected",
    resource_type: "connector_connection",
    resource_id: String(connection.id),
    metadata: { providerKey, authMethod: "oauth", account: test.account ?? null },
  });
  await recordActivity({ orgId: String(stateRow.org_id), userId: typeof stateRow.user_id === "string" ? stateRow.user_id : null, eventType: "integration_connected", entityType: "connector_connection", entityId: String(connection.id), metadata: { providerKey } });
  return { connectionId: String(connection.id), providerKey, orgId: String(stateRow.org_id) };
}

export async function testConnectorConnection(input: { orgId: string; connectionId: string; userId?: string | null }): Promise<{ ok: boolean; detail: string; account?: string }> {
  await ensureExtensionSeed();
  await assertGlobalControlEnabled("connector", "Connector connections are temporarily disabled by a platform admin.");
  await checkFeature({ orgId: input.orgId, featureKey: "connectors", userId: input.userId ?? null });
  const store = getStore();
  const connection = await store.getOne<Record<string, unknown>>("user_connector_connections", { id: input.connectionId, org_id: input.orgId });
  if (!connection) throw new AppError("NOT_FOUND", "Connection not found.", 404);
  if (connection.user_id != null && String(connection.user_id) !== String(input.userId ?? "")) {
    throw new AppError("FORBIDDEN", "This connection belongs to another user.", 403, { code: "CONNECTION_OWNER_MISMATCH" });
  }
  if (connection.status === "revoked") throw new AppError("CONNECTOR_AUTH_REQUIRED", "Connection has been revoked. Reconnect it.", 401);
  const providerKey = String(connection.provider_key);
  const adapter = getAdapter(providerKey);
  if (!adapter) throw new AppError("CONNECTOR_NOT_CONFIGURED", `${providerKey} adapter is unavailable.`, 503);
  const started = Date.now();
  try {
    const credentials = await loadCredentials(input.orgId, input.connectionId);
    const result = await adapter.testConnection(credentials);
    await store.updateRows("user_connector_connections", { id: input.connectionId }, {
      last_tested_at: new Date().toISOString(),
      status: result.ok ? "connected" : "error",
      external_account_id: result.account ?? connection.external_account_id ?? null,
      external_email: result.email ?? connection.external_email ?? null,
    });
    await store.insertRow("connector_health_checks", {
      provider_key: providerKey,
      connection_id: input.connectionId,
      status: result.ok ? "healthy" : "unhealthy",
      latency_ms: Date.now() - started,
      error: result.ok ? null : result.detail,
    });
    return { ok: result.ok, detail: result.detail, ...(result.account ? { account: result.account } : {}) };
  } catch (error) {
    const message = error instanceof AppError ? error.message : error instanceof Error ? error.message : "Connection test failed.";
    await store.updateRows("user_connector_connections", { id: input.connectionId }, { status: "error", last_tested_at: new Date().toISOString() });
    await store.insertRow("connector_health_checks", { provider_key: providerKey, connection_id: input.connectionId, status: "unhealthy", latency_ms: Date.now() - started, error: message });
    throw error;
  }
}

export async function executeConnectorAction(input: {
  orgId: string;
  userId: string | null;
  connectionId: string;
  action: string;
  input?: Record<string, unknown>;
  idempotencyKey?: string | null;
}): Promise<{ jobId: string; data: unknown; summary: string; idempotent?: boolean }> {
  await ensureExtensionSeed();
  await assertGlobalControlEnabled("connector", "Connector execution is temporarily disabled by a platform admin.");
  await checkFeature({ orgId: input.orgId, featureKey: "connectors", userId: input.userId });
  const store = getStore();
  const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
  const jobsToday = await store.list<Record<string, unknown>>("connector_execution_jobs", { org_id: input.orgId }, { limit: 2000 });
  await assertUsageLimit({ resource: "connector_executions_per_day", current: jobsToday.filter((row) => Date.parse(String(row.created_at ?? 0)) >= dayStart.getTime()).length, orgId: input.orgId });
  const connection = await store.getOne<Record<string, unknown>>("user_connector_connections", { id: input.connectionId, org_id: input.orgId });
  if (!connection) throw new AppError("NOT_FOUND", "Connection not found.", 404);
  if (connection.user_id != null && String(connection.user_id) !== String(input.userId ?? "")) {
    throw new AppError("FORBIDDEN", "This connection belongs to another user.", 403, { code: "CONNECTION_OWNER_MISMATCH" });
  }
  if (connection.status !== "connected") throw new AppError("CONNECTOR_AUTH_REQUIRED", `Connection is ${String(connection.status)}. Reconnect before running actions.`, 401);
  const providerKey = String(connection.provider_key);
  const adapter = getAdapter(providerKey);
  if (!adapter) throw new AppError("CONNECTOR_NOT_CONFIGURED", `${providerKey} adapter is unavailable.`, 503);
  if (!adapter.actions.includes(input.action)) throw new AppError("VALIDATION_ERROR", `Action "${input.action}" is not supported by ${providerKey}.`, 400);
  if (input.idempotencyKey) {
    const existing = await store.getOne<Record<string, unknown>>("connector_execution_jobs", { org_id: input.orgId, idempotency_key: input.idempotencyKey, status: "succeeded" });
    if (existing) {
      const result = (existing.result ?? {}) as { data?: unknown; summary?: string };
      return { jobId: String(existing.id), data: result.data ?? null, summary: result.summary ?? "Cached idempotent result.", idempotent: true };
    }
  }
  try {
    assertRateLimit(input.connectionId, 60, 60);
  } catch (error) {
    if (error instanceof ConnectorError) {
      const retryAfterSeconds = Number((error.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds ?? 60);
      await store.insertRow("connector_rate_limit_events", { org_id: input.orgId, provider_key: providerKey, connection_id: input.connectionId, limit_value: 60, window_seconds: 60, metadata: { retryAfterSeconds } });
      throw new AppError("RATE_LIMITED", error.message, 429);
    }
    throw error;
  }
  const job = await store.insertRow("connector_execution_jobs", {
    org_id: input.orgId,
    provider_key: providerKey,
    connection_id: input.connectionId,
    action_key: input.action,
    input: input.input ?? {},
    status: "running",
    idempotency_key: input.idempotencyKey ?? null,
    result: null,
    error: null,
  });
  const jobId = String(job.id);
  const started = Date.now();
  try {
    const credentials = await loadCredentials(input.orgId, input.connectionId);
    const result = await adapter.executeAction({ action: input.action, input: input.input ?? {}, credentials });
    await store.updateRows("connector_execution_jobs", { id: jobId }, { status: "succeeded", result: { data: result.data, summary: result.summary } });
    await store.insertRow("connector_execution_events", {
      org_id: input.orgId,
      job_id: jobId,
      connection_id: input.connectionId,
      provider_key: providerKey,
      action_key: input.action,
      status: "succeeded",
      latency_ms: Date.now() - started,
      metadata: { summary: result.summary },
    });
    await store.insertRow("connector_usage_events", { org_id: input.orgId, provider_key: providerKey, connection_id: input.connectionId, action_key: input.action, amount: 1, metadata: null });
    await store.updateRows("user_connector_connections", { id: input.connectionId }, { last_tested_at: new Date().toISOString() });
    await store.insertRow("connector_health_checks", { provider_key: providerKey, connection_id: input.connectionId, status: "healthy", latency_ms: Date.now() - started, error: null });
    return { jobId, data: result.data, summary: result.summary };
  } catch (error) {
    const appError = error instanceof AppError ? error : new AppError("PROVIDER_ERROR", error instanceof Error ? error.message : "Connector action failed.", 502);
    await store.updateRows("connector_execution_jobs", { id: jobId }, { status: "failed", error: appError.message });
    await store.insertRow("connector_execution_events", {
      org_id: input.orgId,
      job_id: jobId,
      connection_id: input.connectionId,
      provider_key: providerKey,
      action_key: input.action,
      status: "failed",
      latency_ms: Date.now() - started,
      error: appError.message,
    });
    await store.insertRow("connector_health_checks", { provider_key: providerKey, connection_id: input.connectionId, status: "unhealthy", latency_ms: Date.now() - started, error: appError.message });
    throw appError;
  }
}

export async function revokeConnectorConnection(input: { orgId: string; connectionId: string; userId: string | null; adminOverride?: boolean }): Promise<void> {
  await ensureExtensionSeed();
  const store = getStore();
  const connection = await store.getOne<Record<string, unknown>>("user_connector_connections", { id: input.connectionId, org_id: input.orgId });
  if (!connection) throw new AppError("NOT_FOUND", "Connection not found.", 404);
  assertConnectionAccess(connection, input.userId, input.adminOverride === true);
  await store.updateRows("user_connector_connections", { id: input.connectionId }, { status: "revoked" });
  await store.deleteRows("connector_credential_references", { org_id: input.orgId, connection_id: input.connectionId });
  await store.insertRow("connector_execution_events", {
    org_id: input.orgId,
    connection_id: input.connectionId,
    provider_key: String(connection.provider_key),
    action_key: "revoke",
    status: "revoked",
    latency_ms: 0,
    metadata: { revokedBy: input.userId },
  });
  await store.writeAudit({
    org_id: input.orgId,
    actor_user_id: input.userId,
    action: "connector.revoked",
    resource_type: "connector_connection",
    resource_id: input.connectionId,
    metadata: { providerKey: String(connection.provider_key) },
  });
  await recordActivity({ orgId: input.orgId, userId: input.userId, eventType: "integration_revoked", entityType: "connector_connection", entityId: input.connectionId, metadata: { providerKey: String(connection.provider_key) } });
}

export async function listConnectorEvents(orgId: string, limit = 100): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const [events, jobs] = await Promise.all([
    getStore().list<Record<string, unknown>>("connector_execution_events", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit }),
    getStore().list<Record<string, unknown>>("connector_execution_jobs", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit }),
  ]);
  return [...events, ...jobs.map((job) => ({ ...job, kind: "job" }))].slice(0, limit);
}

export async function handleConnectorWebhook(input: { provider: "github" | "stripe" | "generic"; rawBody: string; signature: string | null; timestamp?: string | null }): Promise<{ accepted: boolean; reason?: string }> {
  const secretEnv = input.provider === "github" ? "GITHUB_WEBHOOK_SECRET" : input.provider === "stripe" ? "STRIPE_WEBHOOK_SECRET" : "CONNECTOR_WEBHOOK_SECRET";
  const secret = readEnv(secretEnv);
  if (!secret) throw new AppError("CONNECTOR_NOT_CONFIGURED", `${input.provider} webhook secret is not configured.`, 503);
  const verified = verifyConnectorWebhook({ provider: input.provider, rawBody: input.rawBody, signature: input.signature, secret, ...(input.timestamp !== undefined ? { timestamp: input.timestamp } : {}) });
  if (!verified) throw new AppError("INVALID_SIGNATURE", "Webhook signature verification failed.", 401);
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(input.rawBody) as Record<string, unknown>;
  } catch {
    throw new AppError("VALIDATION_ERROR", "Connector webhook payload must be valid JSON.", 400);
  }
  const deliveryId = String(payload.delivery ?? payload.id ?? "").trim();
  const store = getStore();
  if (deliveryId) {
    const recent = await store.list<Record<string, unknown>>("connector_webhooks", { provider_key: input.provider }, { orderBy: "created_at", ascending: false, limit: 200 });
    if (recent.some((row) => String((row.config as Record<string, unknown> | null)?.deliveryId ?? "") === deliveryId)) {
      return { accepted: true };
    }
  }
  await store.insertRow("connector_webhooks", {
    org_id: null,
    provider_key: input.provider,
    connection_id: null,
    secret_ref: secretEnv,
    config: { event: String(payload.action ?? payload.type ?? "unknown"), deliveryId },
  });
  return { accepted: true };
}

export async function createConnectorWorkflow(input: { orgId: string; userId?: string | null; name: string; trigger: JsonObject; steps: JsonObject[]; enabled?: boolean }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  await checkFeature({ orgId: input.orgId, featureKey: "connector_workflows" });
  if (input.steps.length === 0) throw new AppError("VALIDATION_ERROR", "A workflow needs at least one step.", 400);
  if (input.steps.length > 25) throw new AppError("VALIDATION_ERROR", "A workflow cannot exceed 25 steps.", 400);
  const store = getStore();
  const normalizedSteps: JsonObject[] = [];
  for (const step of input.steps) {
    const connectionId = typeof step.connectionId === "string" ? step.connectionId.trim() : "";
    if (!connectionId) throw new AppError("VALIDATION_ERROR", "Workflow step is missing a connection.", 400);
    const connection =
      (await store.getOne<Record<string, unknown>>("user_connector_connections", { id: connectionId, org_id: input.orgId })) ??
      (await store.getOne<Record<string, unknown>>("workspace_connector_connections", { id: connectionId, org_id: input.orgId }));
    if (!connection) throw new AppError("VALIDATION_ERROR", "Workflow step references a connection that does not exist.", 400);
    if ("user_id" in connection && connection.user_id && (!input.userId || String(connection.user_id) !== input.userId)) {
      throw new AppError("FORBIDDEN", "Workflow step cannot bind another user's personal connection.", 403);
    }
    const providerKey = String(connection.provider_key ?? "");
    const adapter = getAdapter(providerKey);
    if (!adapter || !adapter.actions.includes(String(step.action ?? ""))) {
      throw new AppError("VALIDATION_ERROR", `Workflow step references unsupported action ${providerKey}.${String(step.action ?? "")}.`, 400);
    }
    normalizedSteps.push({ ...step, connectionId, providerKey });
  }
  return store.insertRow("connector_workflows", {
    org_id: input.orgId,
    name: input.name,
    trigger: input.trigger,
    steps: normalizedSteps,
    enabled: input.enabled ?? true,
  });
}

export async function listConnectorWorkflows(orgId: string): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("connector_workflows", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 50 });
}

export async function runConnectorWorkflow(input: { orgId: string; userId: string | null; workflowId: string; triggerPayload?: JsonObject }): Promise<{ runId: string; status: string; results: Array<Record<string, unknown>> }> {
  await ensureExtensionSeed();
  await checkFeature({ orgId: input.orgId, featureKey: "connector_workflows", userId: input.userId });
  const store = getStore();
  const workflow = await store.getOne<Record<string, unknown>>("connector_workflows", { id: input.workflowId, org_id: input.orgId });
  if (!workflow) throw new AppError("NOT_FOUND", "Workflow not found.", 404);
  if (!workflow.enabled) throw new AppError("CONFLICT", "Workflow is disabled.", 409);
  const run = await store.insertRow("connector_workflow_runs", {
    org_id: input.orgId,
    workflow_id: input.workflowId,
    status: "running",
    trigger_payload: input.triggerPayload ?? {},
    result: null,
  });
  const steps = Array.isArray(workflow.steps) ? (workflow.steps as Array<Record<string, unknown>>) : [];
  const results: Array<Record<string, unknown>> = [];
  try {
    for (const step of steps) {
      const connectionId = String(step.connectionId ?? "");
      if (!connectionId) throw new AppError("VALIDATION_ERROR", "Workflow step is missing a connection.", 400);
      const result = await executeConnectorAction({
        orgId: input.orgId,
        userId: input.userId,
        connectionId,
        action: String(step.action ?? ""),
        input: (step.input as Record<string, unknown> | undefined) ?? {},
      });
      results.push({ action: step.action, summary: result.summary, data: result.data });
    }
    await store.updateRows("connector_workflow_runs", { id: run.id }, { status: "succeeded", result: { results } });
    return { runId: String(run.id), status: "succeeded", results };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Workflow failed.";
    await store.updateRows("connector_workflow_runs", { id: run.id }, { status: "failed", result: { results, error: message } });
    throw error;
  }
}
