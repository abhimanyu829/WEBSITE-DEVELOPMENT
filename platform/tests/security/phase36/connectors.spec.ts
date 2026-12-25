import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import {
  connectConnectorAccount,
  consumeOAuthState,
  createCustomConnector,
  createCustomMcpServer,
  createOAuthState,
  executeConnectorOperation,
  grantConnectorToSession,
  listConnectorCatalog,
  listCustomConnectors,
  listCustomMcpServers,
  listMcpRegistry,
  listVaultKeyMetadata,
  readVaultSecret,
  revokeConnectorGrant,
  rotateVaultRecord,
  testCustomConnectorDefinition,
  writeVaultSecret,
  type FetchLike,
} from "@getlayers/connector-gateway";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { createEditorSession } from "@/features/agent/sessions";
import { gateConnectorFeature } from "@/features/phase36/connector-service";

let fixture: RuntimeFixture;
beforeAll(async () => {
  fixture = await initRuntimeFixture("phase38-connectors-");
  process.env.CONNECTOR_VAULT_KEY_V2 = Buffer.alloc(32, 12).toString("base64");
});
afterAll(() => fixture.cleanup());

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("Phase 38 connector vault and OAuth state", () => {
  it("stores AES-256-GCM encrypted records with AAD binding, rotation and audited reads", async () => {
    const orgId = await fixture.createOrg("pro");
    const plaintext = JSON.stringify({ apiKey: "sk_test_super_secret_12345" });
    const row = await writeVaultSecret({ orgId, service: "stripe", alias: "billing", credentialType: "api_key", plaintext, actorUserId: "tester" });
    expect(String(row.ciphertext)).not.toContain("sk_test_super_secret_12345");
    expect(String(row.ciphertext)).not.toContain("apiKey");
    expect(String(row.kms_key_id)).toMatch(/^local-kms:v1:/);
    expect(String(row.kms_key_id)).not.toContain(process.env.CONNECTOR_VAULT_KEY!.slice(0, 12));
    const stored = await getStore().getOne<Record<string, unknown>>("connector_vault_records", { id: row.id, org_id: orgId });
    expect(JSON.stringify(stored)).not.toContain("sk_test_super_secret_12345");
    expect(stored?.nonce).toBeTruthy();
    expect(stored?.auth_tag).toBeTruthy();

    const decrypted = await readVaultSecret({ orgId, recordId: String(row.id), actorUserId: "tester" });
    expect(decrypted).toBe(plaintext);

    // AAD binds the record: moving ciphertext to a different alias/service fails authentication.
    await getStore().updateRows("connector_vault_records", { id: row.id }, { alias: "tampered-alias" });
    await expectAppError(() => readVaultSecret({ orgId, recordId: String(row.id) }), "INTEGRITY_MISMATCH", "VAULT_AUTH_FAILED");
    await getStore().updateRows("connector_vault_records", { id: row.id }, { alias: "billing" });

    const rotated = await rotateVaultRecord({ orgId, recordId: String(row.id), newKeyVersion: 2, actorUserId: "tester" });
    expect(Number(rotated.key_version)).toBe(2);
    expect(String(rotated.kms_key_id)).toMatch(/^local-kms:v2:/);
    expect(await readVaultSecret({ orgId, recordId: String(row.id) })).toBe(plaintext);
    const keyMeta = await listVaultKeyMetadata();
    expect(keyMeta.some((meta) => Number(meta.key_version) === 2 && String(meta.kms_key_id).startsWith("local-kms:v2:"))).toBe(true);
    expect(JSON.stringify(keyMeta)).not.toContain(process.env.CONNECTOR_VAULT_KEY!.slice(0, 16));

    const audits = await getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId }, { limit: 200 });
    expect(audits.some((entry) => entry.action === "gateway.vault.secret_written")).toBe(true);
    expect(audits.some((entry) => entry.action === "gateway.vault.secret_read")).toBe(true);
    expect(audits.some((entry) => entry.action === "gateway.vault.key_rotated")).toBe(true);
  });

  it("enforces single-use OAuth state bound to tenant/user/service/alias with 15-minute expiry", async () => {
    const orgA = await fixture.createOrg("pro");
    const orgB = await fixture.createOrg("pro");
    const created = await createOAuthState({ orgId: orgA, userId: "user-a", serviceKey: "stripe", alias: "billing" });
    const expiresIn = Date.parse(created.expiresAt) - Date.now();
    expect(expiresIn).toBeGreaterThan(14 * 60 * 1000);
    expect(expiresIn).toBeLessThanOrEqual(15 * 60 * 1000 + 2000);

    await expectAppError(() => consumeOAuthState({ state: created.state, orgId: orgB, userId: "user-a", serviceKey: "stripe", alias: "billing" }), "REAUTH_REQUIRED", "OAUTH_STATE_BINDING_MISMATCH");
    await expectAppError(() => consumeOAuthState({ state: created.state, orgId: orgA, userId: "user-other", serviceKey: "stripe", alias: "billing" }), "REAUTH_REQUIRED", "OAUTH_STATE_BINDING_MISMATCH");
    await expectAppError(() => consumeOAuthState({ state: created.state, orgId: orgA, userId: "user-a", serviceKey: "stripe", alias: "other" }), "REAUTH_REQUIRED", "OAUTH_STATE_BINDING_MISMATCH");
    const consumed = await consumeOAuthState({ state: created.state, orgId: orgA, userId: "user-a", serviceKey: "stripe", alias: "billing" });
    expect(consumed.consumed_at).toBeTruthy();
    await expectAppError(() => consumeOAuthState({ state: created.state, orgId: orgA, userId: "user-a", serviceKey: "stripe", alias: "billing" }), "REAUTH_REQUIRED", "OAUTH_STATE_REUSED");

    const expiring = await createOAuthState({ orgId: orgA, userId: "user-a", serviceKey: "stripe", alias: "billing", ttlMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await expectAppError(() => consumeOAuthState({ state: expiring.state, orgId: orgA, userId: "user-a", serviceKey: "stripe", alias: "billing" }), "REAUTH_REQUIRED", "OAUTH_STATE_EXPIRED");
    await expectAppError(() => consumeOAuthState({ state: "unknown-state", orgId: orgA, userId: "user-a", serviceKey: "stripe", alias: "billing" }), "REAUTH_REQUIRED", "OAUTH_STATE_INVALID");
  });
});

describe("Phase 39 connector gateway accounts, grants and fail-closed execution", () => {
  it("lists only real adapters as available; coming-soon catalog entries are not connectable", async () => {
    const catalog = await listConnectorCatalog();
    const available = catalog.filter((entry) => entry.status === "available").map((entry) => entry.service_key).sort();
    expect(available).toEqual(["stripe", "supabase"]);
    for (const entry of catalog) {
      if (entry.status === "available") {
        expect(entry.connectable).toBe(true);
        expect(entry.operations.length).toBeGreaterThan(0);
      } else {
        expect(entry.status).toBe("coming_soon");
        expect(entry.connectable).toBe(false);
        expect(entry.operations).toEqual([]);
      }
    }
    expect(catalog.some((entry) => entry.service_key === "notion" && entry.name === "Notion")).toBe(true);
    expect(catalog.some((entry) => entry.service_key === "github" && entry.kind === "chat_mcp")).toBe(true);

    const orgId = await fixture.createOrg("pro");
    await expectAppError(
      () => connectConnectorAccount({ orgId, actorUserId: "tester", serviceKey: "notion", alias: "docs", credentials: { apiKey: "notion-secret-123" } }),
      "CONNECTOR_NOT_CONFIGURED",
    );
  });

  it("gates connection by plan entitlement, vaults secrets, grants per session and executes via capability handle", async () => {
    const proOrg = await fixture.createOrg("pro");
    const freeOrg = await fixture.createOrg("free");
    const userId = `user-${fixture.suffix()}`;
    const auth = fixture.authFor(proOrg, { userId, plan: "pro" });
    const projectId = await fixture.createProject(proOrg, userId);
    const session = await createEditorSession({ auth, projectId });

    // Free plan is denied before any credential is vaulted.
    const freeAuth = fixture.authFor(freeOrg, { userId: `free-${fixture.suffix()}`, plan: "free" });
    await expectAppError(
      () => connectConnectorAccount({
        orgId: freeOrg,
        actorUserId: freeAuth.userId,
        serviceKey: "stripe",
        alias: "billing",
        credentials: { apiKey: "sk_test_free_denied_123" },
        assertFeature: (featureKey) => gateConnectorFeature({ orgId: freeOrg, userId: freeAuth.userId, featureKey, surface: "ui" }),
      }),
      "FEATURE_RESTRICTED",
    );
    expect((await getStore().list<Record<string, unknown>>("gateway_connector_accounts", { org_id: freeOrg }, { limit: 10 })).length).toBe(0);

    const account = await connectConnectorAccount({
      orgId: proOrg,
      actorUserId: userId,
      serviceKey: "stripe",
      alias: `billing-${fixture.suffix()}`,
      authType: "api_key",
      credentials: { apiKey: "sk_test_pro_secret_12345" },
      assertFeature: (featureKey) => gateConnectorFeature({ orgId: proOrg, userId, featureKey, surface: "ui" }),
    });
    expect(account.status).toBe("connected");
    expect(account.serviceKey).toBe("stripe");
    expect(account.credentialHandle).toMatch(/^vault:/);
    expect(JSON.stringify(account)).not.toContain("sk_test_pro_secret_12345");
    const accountRow = await getStore().getOne<Record<string, unknown>>("gateway_connector_accounts", { id: String(account.id), org_id: proOrg });
    expect(accountRow).toBeTruthy();
    const vaultRow = await getStore().getOne<Record<string, unknown>>("connector_vault_records", { id: String(accountRow!.vault_record_id), org_id: proOrg });
    expect(JSON.stringify(vaultRow)).not.toContain("sk_test_pro_secret_12345");

    // No grant => GRANT_REQUIRED (fail closed, no fetch attempted).
    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls += 1;
      return jsonResponse({ data: [{ id: "cus_123", email: "customer@example.test", status: "active" }] });
    }) as unknown as FetchLike;
    await expectAppError(
      () => executeConnectorOperation({ orgId: proOrg, editorSessionId: session.id, grantId: "grant-missing", serviceKey: "stripe", operation: "list_customers", fetchImpl: mockFetch }),
      "GRANT_REQUIRED",
    );
    expect(fetchCalls).toBe(0);

    const grant = await grantConnectorToSession({ orgId: proOrg, editorSessionId: session.id, taskId: "task-stripe", accountId: String(account.id), scopes: ["list_customers"], actorUserId: userId });
    expect(grant.capabilityHandle).toMatch(/^connector_grant:/);
    const executed = await executeConnectorOperation({
      orgId: proOrg,
      editorSessionId: session.id,
      grantId: String(grant.id),
      serviceKey: "stripe",
      operation: "list_customers",
      input: { limit: 5 },
      taskId: "task-stripe",
      assertFeature: (featureKey) => gateConnectorFeature({ orgId: proOrg, userId, featureKey, surface: "graph_tool" }),
      fetchImpl: mockFetch,
      actorUserId: userId,
    });
    expect(executed.connector_grant_id).toBe(String(grant.id));
    expect(executed.serviceKey).toBe("stripe");
    expect(executed.result).toMatchObject({ provider: "stripe", operation: "list_customers", count: 1 });
    expect(JSON.stringify(executed)).not.toContain("sk_test_pro_secret_12345");
    expect(fetchCalls).toBe(1);

    // Operation outside grant scope is denied.
    await expectAppError(
      () => executeConnectorOperation({ orgId: proOrg, editorSessionId: session.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_payment_intents", fetchImpl: mockFetch }),
      "GRANT_REQUIRED",
    );
    // Wrong session cannot reuse the grant.
    const otherSession = await createEditorSession({ auth, projectId });
    await expectAppError(
      () => executeConnectorOperation({ orgId: proOrg, editorSessionId: otherSession.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_customers", fetchImpl: mockFetch }),
      "GRANT_REQUIRED",
    );
    // Revoked grant is denied.
    await revokeConnectorGrant({ orgId: proOrg, grantId: String(grant.id), actorUserId: userId, reason: "spec revoke" });
    await expectAppError(
      () => executeConnectorOperation({ orgId: proOrg, editorSessionId: session.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_customers", fetchImpl: mockFetch }),
      "GRANT_REQUIRED",
    );

    const events = await getStore().list<Record<string, unknown>>("gateway_connector_events", { org_id: proOrg }, { limit: 200 });
    expect(events.some((event) => event.event_type === "account.connected")).toBe(true);
    expect(events.some((event) => event.event_type === "grant.issued")).toBe(true);
    expect(events.some((event) => event.event_type === "operation.executed")).toBe(true);
    expect(events.some((event) => event.event_type === "grant.revoked")).toBe(true);
  });

  it("fails closed on provider outage and revoked/expired credentials with REAUTH_REQUIRED", async () => {
    const orgId = await fixture.createOrg("pro");
    const userId = `user-${fixture.suffix()}`;
    const auth = fixture.authFor(orgId, { userId, plan: "pro" });
    const projectId = await fixture.createProject(orgId, userId);
    const session = await createEditorSession({ auth, projectId });
    const account = await connectConnectorAccount({ orgId, actorUserId: userId, serviceKey: "stripe", alias: `outage-${fixture.suffix()}`, credentials: { apiKey: "sk_test_outage_secret_123" } });
    const grant = await grantConnectorToSession({ orgId, editorSessionId: session.id, accountId: String(account.id), actorUserId: userId });

    const failingFetch = (async () => { throw new Error("network unreachable"); }) as unknown as FetchLike;
    await expectAppError(
      () => executeConnectorOperation({ orgId, editorSessionId: session.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_customers", fetchImpl: failingFetch }),
      "PROVIDER_ERROR",
    );
    const errorFetch = (async () => jsonResponse({ error: "bad gateway" }, 502)) as unknown as FetchLike;
    await expectAppError(
      () => executeConnectorOperation({ orgId, editorSessionId: session.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_customers", fetchImpl: errorFetch }),
      "PROVIDER_ERROR",
    );
    const outageEvents = await getStore().list<Record<string, unknown>>("gateway_connector_events", { org_id: orgId, service_key: "stripe" }, { limit: 100 });
    expect(outageEvents.filter((event) => event.event_type === "operation.failed" && event.status === "error").length).toBeGreaterThanOrEqual(2);

    // An expired OAuth-like token with no refresh handler fails closed with REAUTH_REQUIRED.
    const accountRow = await getStore().getOne<Record<string, unknown>>("gateway_connector_accounts", { id: String(account.id), org_id: orgId });
    await getStore().updateRows("gateway_connector_accounts", { id: account.id }, { metadata: { ...((accountRow?.metadata as Record<string, unknown> | undefined) ?? {}), tokenExpiresAt: new Date(Date.now() - 60_000).toISOString() } });
    await expectAppError(
      () => executeConnectorOperation({ orgId, editorSessionId: session.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_customers" }),
      "REAUTH_REQUIRED",
    );
    const refreshedAccount = await getStore().getOne<Record<string, unknown>>("gateway_connector_accounts", { id: account.id, org_id: orgId });
    expect(refreshedAccount?.status).toBe("reauth_required");
    await expectAppError(
      () => executeConnectorOperation({ orgId, editorSessionId: session.id, grantId: String(grant.id), serviceKey: "stripe", operation: "list_customers" }),
      "REAUTH_REQUIRED",
    );
    await expectAppError(
      () => grantConnectorToSession({ orgId, editorSessionId: session.id, accountId: String(account.id), actorUserId: userId }),
      "REAUTH_REQUIRED",
    );
  });

  it("supports tenant custom REST connector definitions (test-gated) and fails closed custom MCP servers", async () => {
    const orgId = await fixture.createOrg("pro");
    await expectAppError(
      () => createCustomConnector({ orgId, actorUserId: "tester", key: "bad-http", name: "Bad", baseUrl: "http://example.com", operations: [{ key: "ping", method: "GET", path: "/ping" }] }),
      "VALIDATION_ERROR",
    );
    await expectAppError(
      () => createCustomConnector({ orgId, actorUserId: "tester", key: "bad-local", name: "Bad", baseUrl: "https://127.0.0.1/api", operations: [{ key: "ping", method: "GET", path: "/ping" }] }),
      "VALIDATION_ERROR",
    );
    await expectAppError(
      () => createCustomConnector({ orgId, actorUserId: "tester", key: "no-ops", name: "No ops", baseUrl: "https://api.example.com", operations: [] }),
      "VALIDATION_ERROR",
    );
    const created = await createCustomConnector({
      orgId,
      actorUserId: "tester",
      key: "acme_rest",
      name: "Acme REST",
      baseUrl: "https://api.example.com",
      authType: "api_key",
      operations: [{ key: "get_status", method: "GET", path: "/status", description: "Fetch status" }],
    });
    expect(created.status).toBe("coming_soon");
    const okFetch = (async () => jsonResponse({ ok: true })) as unknown as FetchLike;
    const tested = await testCustomConnectorDefinition({ orgId, key: "acme_rest", credentials: { apiKey: "acme-secret-key" }, fetchImpl: okFetch });
    expect(tested.status).toBe("available");
    const listed = await listCustomConnectors(orgId);
    expect(listed.some((row) => row.key === "acme_rest" && row.status === "available")).toBe(true);

    const mcp = await createCustomMcpServer({ orgId, actorUserId: "tester", key: "acme_mcp", name: "Acme MCP", serverUrl: "https://mcp.example.com", tools: ["search"] });
    expect(mcp.status).toBe("coming_soon");
    expect((mcp.metadata as Record<string, unknown>).connectable).toBe(false);
    const mcpList = await listCustomMcpServers(orgId);
    expect(mcpList.some((row) => row.key === "acme_mcp" && row.status === "coming_soon")).toBe(true);
    const registry = await listMcpRegistry();
    expect(registry.length).toBeGreaterThan(0);
    expect(registry.every((row) => row.status === "coming_soon" && row.connectable === false)).toBe(true);
  });
});
