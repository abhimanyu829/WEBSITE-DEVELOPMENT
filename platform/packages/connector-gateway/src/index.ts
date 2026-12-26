import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { readEnv } from "@getlayers/shared/env";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { redactSecrets } from "@getlayers/context-security";

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export type GatewayCredential = Record<string, unknown>;
export type FetchLike = typeof fetch;
export const CONNECTOR_FEATURES = {
  app: "studio.connector.app",
  chatMcp: "studio.connector.chat_mcp",
  custom: "studio.connector.custom",
} as const;

export interface ConnectorOperationDef {
  key: string;
  description: string;
  risk?: number;
}

export interface ConnectorAdapter {
  serviceKey: string;
  kind: "app" | "chat_mcp" | "custom";
  operations: ConnectorOperationDef[];
  validateCredentials(credentials: GatewayCredential): void;
  testConnection(credentials: GatewayCredential, ctx: { fetchImpl?: FetchLike }): Promise<{ ok: boolean; label?: string }>;
  execute(credentials: GatewayCredential, operation: string, input: Record<string, unknown>, ctx: { fetchImpl?: FetchLike }): Promise<Record<string, unknown>>;
  refresh?(credentials: GatewayCredential, ctx: { fetchImpl?: FetchLike }): Promise<GatewayCredential>;
}

export interface ConnectorCatalogRow extends Record<string, unknown> {
  service_key: string;
  name: string;
  kind: "app" | "chat_mcp" | "custom";
  required_feature_key: string;
  status: "available" | "coming_soon";
  adapter_available: boolean;
  operations: ConnectorOperationDef[];
  min_plan_key?: string | null;
}

const ACCOUNT_STATUSES = ["connected", "reauth_required", "revoked", "error"] as const;
export type ConnectorAccountStatus = (typeof ACCOUNT_STATUSES)[number];

/* ------------------------------------------------------------------ */
/* Adapters                                                           */
/* ------------------------------------------------------------------ */

const stripeAdapter: ConnectorAdapter = {
  serviceKey: "stripe",
  kind: "app",
  operations: [
    { key: "list_customers", description: "List Stripe customers", risk: 10 },
    { key: "list_payment_intents", description: "List Stripe payment intents", risk: 15 },
  ],
  validateCredentials(credentials) {
    if (typeof credentials.apiKey !== "string" || credentials.apiKey.trim().length < 8) {
      throw new AppError("VALIDATION_ERROR", "Stripe requires an apiKey credential.", 400);
    }
  },
  async testConnection(credentials, ctx) {
    const response = await safeFetch(ctx.fetchImpl, "https://api.stripe.com/v1/customers?limit=1", {
      method: "GET",
      headers: { Authorization: `Bearer ${String(credentials.apiKey)}`, Accept: "application/json" },
    }, "Stripe");
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Stripe connection test failed with HTTP ${response.status}.`, 502, { provider: "stripe", status: response.status });
    return { ok: true, label: "Stripe account verified" };
  },
  async execute(credentials, operation, input, ctx) {
    let url = "";
    if (operation === "list_customers") {
      const limit = clampLimit(input.limit, 10);
      url = `https://api.stripe.com/v1/customers?limit=${limit}`;
    } else if (operation === "list_payment_intents") {
      const limit = clampLimit(input.limit, 10);
      url = `https://api.stripe.com/v1/payment_intents?limit=${limit}`;
    } else {
      throw new AppError("VALIDATION_ERROR", `Unsupported Stripe operation "${operation}".`, 400);
    }
    const response = await safeFetch(ctx.fetchImpl, url, {
      method: "GET",
      headers: { Authorization: `Bearer ${String(credentials.apiKey)}`, Accept: "application/json" },
    }, "Stripe");
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Stripe operation failed with HTTP ${response.status}.`, 502, { provider: "stripe", status: response.status });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const items = Array.isArray(json.data) ? json.data : [];
    return {
      provider: "stripe",
      operation,
      count: items.length,
      items: items.slice(0, 25).map((item) => {
        const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        return {
          id: typeof row.id === "string" ? row.id : null,
          status: typeof row.status === "string" ? row.status : null,
          email: typeof row.email === "string" ? redactSecrets(row.email).text : null,
          amount: typeof row.amount === "number" ? row.amount : null,
          currency: typeof row.currency === "string" ? row.currency : null,
        };
      }),
    };
  },
};

function supabaseBase(credentials: GatewayCredential): { projectUrl: string; apiKey: string } {
  const apiKey = typeof credentials.apiKey === "string" ? credentials.apiKey.trim() : "";
  if (!apiKey) throw new AppError("VALIDATION_ERROR", "Supabase requires an apiKey credential.", 400);
  const rawUrl = typeof credentials.projectUrl === "string" ? credentials.projectUrl.trim().replace(/\/$/, "") : "";
  if (rawUrl) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new AppError("VALIDATION_ERROR", "Supabase projectUrl must be a valid URL.", 400);
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new AppError("VALIDATION_ERROR", "Supabase projectUrl must use https with no credentials, query or fragment.", 400);
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.supabase\.co$/i.test(parsed.hostname)) {
      throw new AppError("VALIDATION_ERROR", "Supabase projectUrl must target a *.supabase.co project host.", 400);
    }
  }
  return { projectUrl: rawUrl, apiKey };
}

const supabaseAdapter: ConnectorAdapter = {
  serviceKey: "supabase",
  kind: "app",
  operations: [
    { key: "list_projects", description: "List Supabase projects", risk: 10 },
    { key: "run_query", description: "Read rows from a table", risk: 20 },
  ],
  validateCredentials(credentials) {
    supabaseBase(credentials);
  },
  async testConnection(credentials, ctx) {
    const { apiKey } = supabaseBase(credentials);
    const response = await safeFetch(ctx.fetchImpl, "https://api.supabase.com/v1/projects", {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    }, "Supabase");
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Supabase connection test failed with HTTP ${response.status}.`, 502, { provider: "supabase", status: response.status });
    return { ok: true, label: "Supabase account verified" };
  },
  async execute(credentials, operation, input, ctx) {
    const { projectUrl, apiKey } = supabaseBase(credentials);
    if (operation === "list_projects") {
      const response = await safeFetch(ctx.fetchImpl, "https://api.supabase.com/v1/projects", {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      }, "Supabase");
      if (!response.ok) throw new AppError("PROVIDER_ERROR", `Supabase operation failed with HTTP ${response.status}.`, 502, { provider: "supabase", status: response.status });
      const json = (await response.json().catch(() => [])) as unknown;
      const list = Array.isArray(json) ? json : [];
      return { provider: "supabase", operation, count: list.length, projects: list.slice(0, 25).map((item) => {
        const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        return { id: typeof row.id === "string" ? row.id : null, name: typeof row.name === "string" ? row.name : null, region: typeof row.region === "string" ? row.region : null };
      }) };
    }
    if (operation === "run_query") {
      if (!projectUrl) throw new AppError("VALIDATION_ERROR", "Supabase run_query requires projectUrl in credentials.", 400);
      const table = typeof input.table === "string" ? input.table.trim() : "";
      if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(table)) throw new AppError("VALIDATION_ERROR", "Supabase table name is invalid.", 400);
      const limit = clampLimit(input.limit, 20);
      const response = await safeFetch(ctx.fetchImpl, `${projectUrl}/rest/v1/${table}?select=*&limit=${limit}`, {
        method: "GET",
        headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      }, "Supabase");
      if (!response.ok) throw new AppError("PROVIDER_ERROR", `Supabase query failed with HTTP ${response.status}.`, 502, { provider: "supabase", status: response.status });
      const rows = (await response.json().catch(() => [])) as unknown;
      return { provider: "supabase", operation, table, count: Array.isArray(rows) ? rows.length : 0, rows: Array.isArray(rows) ? rows.slice(0, 20).map((r) => sanitizeObject(r)) : [] };
    }
    throw new AppError("VALIDATION_ERROR", `Unsupported Supabase operation "${operation}".`, 400);
  },
};

const adapterOverrides = new Map<string, ConnectorAdapter>();
const BUILT_IN_ADAPTERS = new Map<string, ConnectorAdapter>([
  ["stripe", stripeAdapter],
  ["supabase", supabaseAdapter],
]);

/** Test/integration hook for adapter injection; never exposed to users. */
export function registerConnectorAdapter(adapter: ConnectorAdapter): void {
  adapterOverrides.set(adapter.serviceKey, adapter);
}

export function clearConnectorAdapterOverride(serviceKey: string): void {
  adapterOverrides.delete(serviceKey);
}

export function resolveConnectorAdapter(serviceKey: string): ConnectorAdapter | null {
  return adapterOverrides.get(serviceKey) ?? BUILT_IN_ADAPTERS.get(serviceKey) ?? null;
}

/**
 * Resolves custom REST connectors per workspace only. Custom definitions can
 * never shadow built-in adapters (stripe/supabase) or another tenant's adapter.
 */
export async function resolveConnectorAdapterForOrg(orgId: string, serviceKey: string): Promise<ConnectorAdapter | null> {
  const builtIn = resolveConnectorAdapter(serviceKey);
  if (builtIn) return builtIn;
  if (BUILT_IN_ADAPTERS.has(serviceKey)) return null;
  const row = await getStore().getOne<Record<string, unknown>>("custom_connector_definitions", { org_id: orgId, key: serviceKey });
  if (!row || row.status !== "available") return null;
  try {
    return createCustomRestAdapter({
      key: String(row.key),
      name: String(row.name),
      baseUrl: String(row.base_url),
      authType: String(row.auth_type ?? "api_key"),
      operations: Array.isArray(row.operations) ? (row.operations as CustomConnectorOperation[]) : [],
      allowedHosts: Array.isArray(row.allowed_hosts) ? row.allowed_hosts.map(String) : [],
    });
  } catch {
    return null;
  }
}

const RESERVED_CONNECTOR_KEYS = new Set<string>(["stripe", "supabase"]);

function clampLimit(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(100, Math.trunc(parsed)));
}

async function safeFetch(fetchImpl: FetchLike | undefined, url: string, init: RequestInit, provider: string): Promise<Response> {
  const impl = fetchImpl ?? globalThis.fetch;
  if (typeof impl !== "function") {
    throw new AppError("PROVIDER_NOT_CONFIGURED", `${provider} is unavailable because fetch is not configured. Failing closed.`, 503, { provider });
  }
  try {
    return await impl(url, { ...init, redirect: "error", signal: init.signal ?? AbortSignal.timeout(20_000) });
  } catch {
    throw new AppError("PROVIDER_ERROR", `${provider} provider is unreachable. The connector failed closed.`, 502, { provider, code: "PROVIDER_OUTAGE" });
  }
}

function sanitizeObject(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value).text.slice(0, 1000);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map(sanitizeObject);
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (/token|secret|password|apikey|api_key|authorization/i.test(key)) continue;
    out[key] = sanitizeObject(val);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* AES-256-GCM vault with AAD binding                                 */
/* ------------------------------------------------------------------ */

export interface VaultKeyMaterial {
  version: number;
  key: Buffer;
  keyId: string;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function loadVaultKey(version = 1): Buffer {
  const raw = version > 1 ? readEnv(`CONNECTOR_VAULT_KEY_V${version}`) : (readEnv("CONNECTOR_VAULT_KEY") ?? readEnv("CONNECTOR_VAULT_KEY_V1"));
  if (!raw) {
    const keyName = version > 1 ? `CONNECTOR_VAULT_KEY_V${version}` : "CONNECTOR_VAULT_KEY";
    throw new AppError("CONNECTOR_NOT_CONFIGURED", `Connector vault key ${keyName} is not configured.`, 503);
  }
  let buffer: Buffer;
  try {
    buffer = Buffer.from(raw, "base64");
  } catch {
    throw new AppError("CONNECTOR_NOT_CONFIGURED", "Connector vault key must be base64 encoded.", 503);
  }
  if (buffer.length !== 32) throw new AppError("CONNECTOR_NOT_CONFIGURED", "CONNECTOR_VAULT_KEY must decode to exactly 32 bytes (AES-256).", 503);
  return buffer;
}

export function resolveVaultKey(version = 1): VaultKeyMaterial {
  const key = loadVaultKey(version);
  // KMS key identifier is stored; the raw key never is.
  return { version, key, keyId: `local-kms:v${version}:${digest(key.toString("base64")).slice(0, 16)}` };
}

export function vaultAad(input: { orgId: string; service: string; alias: string; recordId: string; credentialType: string; keyVersion: number }): string {
  return `org_id=${input.orgId}|service=${input.service}|alias=${input.alias}|record_id=${input.recordId}|credential_type=${input.credentialType}|key_version=${input.keyVersion}`;
}

export function encryptVaultValue(plaintext: string, aad: string, key: Buffer): { nonce: string; ciphertext: string; authTag: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return { nonce: iv.toString("base64"), ciphertext: ciphertext.toString("base64"), authTag: authTag.toString("base64") };
}

export function decryptVaultValue(input: { nonce: string; ciphertext: string; authTag: string }, aad: string, key: Buffer): string {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(input.nonce, "base64"));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(input.authTag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(input.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new AppError("INTEGRITY_MISMATCH", "Stored connector credential failed authenticated decryption.", 409, { code: "VAULT_AUTH_FAILED" });
  }
}

async function auditVault(input: { orgId: string; actorUserId: string | null; action: string; recordId: string; service: string; alias: string; metadata?: Record<string, unknown> }): Promise<void> {
  const store = getStore();
  await store.writeAudit({
    org_id: input.orgId,
    actor_user_id: input.actorUserId,
    action: input.action,
    resource_type: "connector_vault_record",
    resource_id: input.recordId,
    metadata: { service: input.service, alias: input.alias, ...(input.metadata ?? {}) },
  });
}

async function ensureVaultKeyMetadata(material: VaultKeyMaterial, actorUserId: string | null): Promise<void> {
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("connector_vault_key_metadata", { key_version: material.version });
  if (!existing) {
    await store.insertRow("connector_vault_key_metadata", {
      key_version: material.version,
      kms_key_id: material.keyId,
      algorithm: "aes-256-gcm",
      status: "active",
      created_at: new Date().toISOString(),
      metadata: { actorUserId },
    });
  }
}

export async function writeVaultSecret(input: {
  orgId: string;
  service: string;
  alias: string;
  credentialType?: string;
  plaintext: string;
  actorUserId: string | null;
  keyVersion?: number;
}): Promise<Record<string, unknown>> {
  const credentialType = input.credentialType ?? "api_key";
  const keyVersion = input.keyVersion ?? 1;
  const material = resolveVaultKey(keyVersion);
  await ensureVaultKeyMetadata(material, input.actorUserId);
  const recordId = randomUUID();
  const aad = vaultAad({ orgId: input.orgId, service: input.service, alias: input.alias, recordId, credentialType, keyVersion });
  const encrypted = encryptVaultValue(input.plaintext, aad, material.key);
  const store = getStore();
  const row = await store.insertRow("connector_vault_records", {
    id: recordId,
    org_id: input.orgId,
    service: input.service,
    alias: input.alias,
    credential_type: credentialType,
    key_version: keyVersion,
    kms_key_id: material.keyId,
    nonce: encrypted.nonce,
    ciphertext: encrypted.ciphertext,
    auth_tag: encrypted.authTag,
    ciphertext_hash: digest(`${encrypted.nonce}:${encrypted.ciphertext}:${encrypted.authTag}`),
    status: "active",
    created_by: input.actorUserId,
    created_at: new Date().toISOString(),
  });
  await auditVault({ orgId: input.orgId, actorUserId: input.actorUserId, action: "gateway.vault.secret_written", recordId, service: input.service, alias: input.alias, metadata: { keyVersion, keyId: material.keyId } });
  await insertGatewayEvent({ orgId: input.orgId, serviceKey: input.service, eventType: "vault.written", detail: { alias: input.alias, keyVersion, keyId: material.keyId } });
  return row;
}

/** Service-role-only read. Callers are gateway internals; every read is audited. */
export async function readVaultSecret(input: { orgId: string; recordId: string; actorUserId?: string | null }): Promise<string> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("connector_vault_records", { id: input.recordId, org_id: input.orgId, status: "active" });
  if (!row) throw new AppError("CONNECTOR_AUTH_REQUIRED", "Stored connector credential is missing or rotated.", 401);
  const material = resolveVaultKey(Number(row.key_version ?? 1));
  if (material.keyId !== String(row.kms_key_id)) {
    throw new AppError("INTEGRITY_MISMATCH", "Vault key metadata does not match the stored credential.", 409);
  }
  const aad = vaultAad({
    orgId: String(row.org_id),
    service: String(row.service),
    alias: String(row.alias),
    recordId: String(row.id),
    credentialType: String(row.credential_type),
    keyVersion: Number(row.key_version),
  });
  const plaintext = decryptVaultValue({ nonce: String(row.nonce), ciphertext: String(row.ciphertext), authTag: String(row.auth_tag) }, aad, material.key);
  await auditVault({ orgId: input.orgId, actorUserId: input.actorUserId ?? null, action: "gateway.vault.secret_read", recordId: String(row.id), service: String(row.service), alias: String(row.alias) });
  return plaintext;
}

export async function rotateVaultRecord(input: { orgId: string; recordId: string; newKeyVersion: number; actorUserId: string | null }): Promise<Record<string, unknown>> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("connector_vault_records", { id: input.recordId, org_id: input.orgId });
  if (!row || row.status !== "active") throw new AppError("NOT_FOUND", "Vault record not found.", 404);
  if (Number(row.key_version) === input.newKeyVersion) throw new AppError("VALIDATION_ERROR", "Record is already encrypted with this key version.", 400);
  const oldKey = resolveVaultKey(Number(row.key_version));
  const oldAad = vaultAad({ orgId: String(row.org_id), service: String(row.service), alias: String(row.alias), recordId: String(row.id), credentialType: String(row.credential_type), keyVersion: Number(row.key_version) });
  const plaintext = decryptVaultValue({ nonce: String(row.nonce), ciphertext: String(row.ciphertext), authTag: String(row.auth_tag) }, oldAad, oldKey.key);
  const newMaterial = resolveVaultKey(input.newKeyVersion);
  await ensureVaultKeyMetadata(newMaterial, input.actorUserId);
  const newAad = vaultAad({ orgId: String(row.org_id), service: String(row.service), alias: String(row.alias), recordId: String(row.id), credentialType: String(row.credential_type), keyVersion: input.newKeyVersion });
  const encrypted = encryptVaultValue(plaintext, newAad, newMaterial.key);
  const now = new Date().toISOString();
  const updated = (await store.updateRows("connector_vault_records", { id: input.recordId }, {
    key_version: input.newKeyVersion,
    kms_key_id: newMaterial.keyId,
    nonce: encrypted.nonce,
    ciphertext: encrypted.ciphertext,
    auth_tag: encrypted.authTag,
    ciphertext_hash: digest(`${encrypted.nonce}:${encrypted.ciphertext}:${encrypted.authTag}`),
    rotated_from: row.id,
    rotated_at: now,
  }))[0];
  const remainingOnOldKey = await store.list<Record<string, unknown>>("connector_vault_records", { key_version: Number(row.key_version), status: "active" }, { limit: 1 });
  if (remainingOnOldKey.length === 0) {
    await store.updateRows("connector_vault_key_metadata", { key_version: Number(row.key_version) }, { status: "rotated", rotated_at: now });
  }
  await auditVault({ orgId: input.orgId, actorUserId: input.actorUserId, action: "gateway.vault.key_rotated", recordId: input.recordId, service: String(row.service), alias: String(row.alias), metadata: { fromKeyVersion: Number(row.key_version), toKeyVersion: input.newKeyVersion, keyId: newMaterial.keyId } });
  await insertGatewayEvent({ orgId: input.orgId, serviceKey: String(row.service), eventType: "vault.key_rotated", detail: { recordId: input.recordId, fromKeyVersion: Number(row.key_version), toKeyVersion: input.newKeyVersion } });
  return updated ?? row;
}

export async function listVaultKeyMetadata(): Promise<Array<Record<string, unknown>>> {
  return getStore().list<Record<string, unknown>>("connector_vault_key_metadata", {}, { orderBy: "key_version", ascending: true, limit: 50 });
}

/* ------------------------------------------------------------------ */
/* Gateway events                                                     */
/* ------------------------------------------------------------------ */

export async function insertGatewayEvent(input: { orgId: string; serviceKey: string; accountId?: string | null; grantId?: string | null; eventType: string; status?: string; errorCode?: string | null; detail?: Record<string, unknown> }): Promise<Record<string, unknown>> {
  return getStore().insertRow("gateway_connector_events", {
    org_id: input.orgId,
    service_key: input.serviceKey,
    account_id: input.accountId ?? null,
    grant_id: input.grantId ?? null,
    event_type: input.eventType,
    status: input.status ?? "ok",
    error_code: input.errorCode ?? null,
    detail: sanitizeObject(input.detail ?? {}),
  });
}

/* ------------------------------------------------------------------ */
/* Catalog                                                            */
/* ------------------------------------------------------------------ */

function normalizeOperations(value: unknown): ConnectorOperationDef[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (typeof item === "string") return { key: item, description: item };
    const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    return { key: String(row.key ?? ""), description: String(row.description ?? row.key ?? ""), ...(typeof row.risk === "number" ? { risk: row.risk } : {}) };
  }).filter((op) => op.key.length > 0);
}

export function catalogEntryView(row: Record<string, unknown>): ConnectorCatalogRow {
  const serviceKey = String(row.service_key);
  const adapter = resolveConnectorAdapter(serviceKey);
  const adapterAvailable = Boolean(adapter && adapter.operations.length > 0);
  const declaredAvailable = row.adapter_available === true && row.status === "available";
  const trulyAvailable = adapterAvailable && declaredAvailable;
  return {
    ...row,
    service_key: serviceKey,
    name: String(row.name ?? serviceKey),
    kind: (String(row.kind ?? "app") as ConnectorCatalogRow["kind"]),
    required_feature_key: String(row.required_feature_key ?? CONNECTOR_FEATURES.app),
    // Only advertise "available" when a real adapter with documented operations exists.
    status: trulyAvailable ? "available" : "coming_soon",
    adapter_available: trulyAvailable,
    operations: trulyAvailable && adapter ? adapter.operations : [],
    connectable: trulyAvailable,
    secretReferenceOnly: true,
  };
}

export async function listConnectorCatalog(): Promise<ConnectorCatalogRow[]> {
  const rows = await getStore().list<Record<string, unknown>>("connector_catalog", { active: true }, { orderBy: "name", ascending: true, limit: 200 });
  return rows.map(catalogEntryView);
}

export async function getConnectorCatalogEntry(serviceKey: string): Promise<ConnectorCatalogRow | null> {
  const row = await getStore().getOne<Record<string, unknown>>("connector_catalog", { service_key: serviceKey });
  return row ? catalogEntryView(row) : null;
}

/* ------------------------------------------------------------------ */
/* OAuth state: single-use, 15 minute, tenant/user/service/alias bound */
/* ------------------------------------------------------------------ */

const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;

export async function createOAuthState(input: { orgId: string; userId: string; serviceKey: string; alias: string; redirectUri?: string | null; ttlMs?: number }): Promise<{ state: string; expiresAt: string }> {
  const ttl = Math.min(input.ttlMs ?? OAUTH_STATE_TTL_MS, OAUTH_STATE_TTL_MS);
  const state = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ttl).toISOString();
  await getStore().insertRow("gateway_oauth_states", {
    org_id: input.orgId,
    user_id: input.userId,
    service_key: input.serviceKey,
    alias: input.alias,
    state_hash: digest(state),
    redirect_uri: input.redirectUri ?? null,
    expires_at: expiresAt,
    metadata: { ttlMs: ttl },
  });
  return { state, expiresAt };
}

export async function consumeOAuthState(input: { state: string; orgId: string; userId: string; serviceKey: string; alias: string }): Promise<Record<string, unknown>> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("gateway_oauth_states", { state_hash: digest(input.state) });
  if (!row) throw new AppError("REAUTH_REQUIRED", "OAuth state is invalid or unknown. Reconnect the integration.", 401, { code: "OAUTH_STATE_INVALID" });
  const now = Date.now();
  if (row.consumed_at) throw new AppError("REAUTH_REQUIRED", "OAuth state has already been used.", 401, { code: "OAUTH_STATE_REUSED" });
  if (Date.parse(String(row.expires_at)) <= now) throw new AppError("REAUTH_REQUIRED", "OAuth state has expired. Reconnect the integration.", 401, { code: "OAUTH_STATE_EXPIRED" });
  if (String(row.org_id) !== input.orgId || String(row.user_id) !== input.userId || String(row.service_key) !== input.serviceKey || String(row.alias) !== input.alias) {
    throw new AppError("REAUTH_REQUIRED", "OAuth state is bound to a different tenant, user, service or alias.", 401, { code: "OAUTH_STATE_BINDING_MISMATCH" });
  }
  const consumedAt = new Date().toISOString();
  const updated = await store.updateRows("gateway_oauth_states", { id: row.id, consumed_at: null }, { consumed_at: consumedAt });
  if (updated.length === 0) throw new AppError("REAUTH_REQUIRED", "OAuth state has already been consumed.", 401, { code: "OAUTH_STATE_REUSED" });
  return updated[0] ?? row;
}

/* ------------------------------------------------------------------ */
/* Accounts and grants                                                */
/* ------------------------------------------------------------------ */

function accountView(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    orgId: row.org_id,
    serviceKey: row.service_key,
    alias: row.alias,
    authType: row.auth_type,
    status: row.status,
    accountLabel: row.account_label ?? null,
    scopes: Array.isArray(row.scopes) ? row.scopes : [],
    vaultRecordId: row.vault_record_id ?? null,
    lastTestedAt: row.last_tested_at ?? null,
    lastError: row.last_error ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // Secrets are never returned; only a capability handle identifier.
    credentialHandle: row.vault_record_id ? `vault:${String(row.vault_record_id).slice(0, 8)}` : null,
  };
}

export async function connectConnectorAccount(input: {
  orgId: string;
  actorUserId: string | null;
  serviceKey: string;
  alias: string;
  authType?: string;
  credentials: GatewayCredential;
  scopes?: string[];
  accountLabel?: string;
  assertFeature?: (featureKey: string) => Promise<void>;
}): Promise<Record<string, unknown>> {
  const catalog = await getConnectorCatalogEntry(input.serviceKey);
  if (!catalog || !catalog.adapter_available || catalog.status !== "available") {
    throw new AppError("CONNECTOR_NOT_CONFIGURED", `${input.serviceKey} is not connectable yet (coming soon). No adapter is available.`, 503);
  }
  if (input.assertFeature) await input.assertFeature(catalog.required_feature_key);
  const adapter = await resolveConnectorAdapterForOrg(input.orgId, input.serviceKey);
  if (!adapter || adapter.operations.length === 0) throw new AppError("CONNECTOR_NOT_CONFIGURED", `${input.serviceKey} has no available adapter.`, 503);
  const authType = input.authType ?? "api_key";
  const declaredAuth = Array.isArray(catalog.auth_methods) ? catalog.auth_methods.map(String) : [];
  if (declaredAuth.length > 0 && !declaredAuth.includes(authType)) {
    throw new AppError("VALIDATION_ERROR", `${input.serviceKey} does not support auth type "${authType}".`, 400);
  }
  adapter.validateCredentials(input.credentials);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("gateway_connector_accounts", { org_id: input.orgId, service_key: input.serviceKey, alias: input.alias });
  const vault = await writeVaultSecret({
    orgId: input.orgId,
    service: input.serviceKey,
    alias: input.alias,
    credentialType: authType,
    plaintext: JSON.stringify(input.credentials),
    actorUserId: input.actorUserId,
  });
  const now = new Date().toISOString();
  const scopes = input.scopes && input.scopes.length > 0 ? input.scopes : adapter.operations.map((op) => op.key);
  if (existing) {
    await store.updateRows("connector_vault_records", { id: existing.vault_record_id }, { status: "rotated", rotated_at: now });
    const updated = (await store.updateRows("gateway_connector_accounts", { id: existing.id }, {
      auth_type: authType,
      vault_record_id: vault.id,
      status: "connected",
      account_label: input.accountLabel ?? String(input.credentials.accountLabel ?? existing.account_label ?? input.alias),
      scopes,
      last_error: null,
      updated_at: now,
    }))[0];
    await insertGatewayEvent({ orgId: input.orgId, serviceKey: input.serviceKey, accountId: String(existing.id), eventType: "account.reconnected", detail: { alias: input.alias } });
    return accountView(updated ?? existing);
  }
  const account = await store.insertRow("gateway_connector_accounts", {
    org_id: input.orgId,
    service_key: input.serviceKey,
    alias: input.alias,
    auth_type: authType,
    vault_record_id: vault.id,
    status: "connected",
    account_label: input.accountLabel ?? String(input.credentials.accountLabel ?? input.alias),
    scopes,
    metadata: {},
    connected_by: input.actorUserId,
    created_at: now,
    updated_at: now,
  });
  await insertGatewayEvent({ orgId: input.orgId, serviceKey: input.serviceKey, accountId: String(account.id), eventType: "account.connected", detail: { alias: input.alias } });
  await store.writeAudit({
    org_id: input.orgId,
    actor_user_id: input.actorUserId,
    action: "gateway.connector_account.connected",
    resource_type: "gateway_connector_account",
    resource_id: String(account.id),
    metadata: { serviceKey: input.serviceKey, alias: input.alias },
  });
  return accountView(account);
}

export async function listConnectorAccounts(orgId: string): Promise<Array<Record<string, unknown>>> {
  const rows = await getStore().list<Record<string, unknown>>("gateway_connector_accounts", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 200 });
  return rows.map(accountView);
}

export async function testConnectorAccount(input: { orgId: string; accountId: string; actorUserId?: string | null; fetchImpl?: FetchLike }): Promise<Record<string, unknown>> {
  const store = getStore();
  const account = await store.getOne<Record<string, unknown>>("gateway_connector_accounts", { id: input.accountId, org_id: input.orgId });
  if (!account) throw new AppError("NOT_FOUND", "Connector account not found.", 404);
  const adapter = await resolveConnectorAdapterForOrg(input.orgId, String(account.service_key));
  if (!adapter) throw new AppError("CONNECTOR_NOT_CONFIGURED", `${String(account.service_key)} has no adapter.`, 503);
  try {
    const plaintext = await readVaultSecret({ orgId: input.orgId, recordId: String(account.vault_record_id), actorUserId: input.actorUserId ?? null });
    const credentials = JSON.parse(plaintext) as GatewayCredential;
    const result = await adapter.testConnection(credentials, input.fetchImpl ? { fetchImpl: input.fetchImpl } : {});
    if (!result.ok) throw new AppError("PROVIDER_ERROR", "Connector connection test failed.", 502);
    const now = new Date().toISOString();
    const updated = (await store.updateRows("gateway_connector_accounts", { id: input.accountId }, { status: "connected", last_tested_at: now, last_error: null, updated_at: now }))[0];
    await insertGatewayEvent({ orgId: input.orgId, serviceKey: String(account.service_key), accountId: input.accountId, eventType: "account.tested", detail: { ok: true } });
    return accountView(updated ?? account);
  } catch (error) {
    const code = error instanceof AppError ? error.code : "PROVIDER_ERROR";
    const now = new Date().toISOString();
    await store.updateRows("gateway_connector_accounts", { id: input.accountId }, {
      status: code === "CONNECTOR_AUTH_REQUIRED" || code === "REAUTH_REQUIRED" ? "reauth_required" : "error",
      last_tested_at: now,
      last_error: error instanceof Error ? error.message.slice(0, 400) : "connection test failed",
      updated_at: now,
    });
    await insertGatewayEvent({ orgId: input.orgId, serviceKey: String(account.service_key), accountId: input.accountId, eventType: "account.test_failed", status: "error", errorCode: code, detail: { message: error instanceof Error ? error.message.slice(0, 200) : "failed" } });
    throw error instanceof AppError ? error : new AppError("PROVIDER_ERROR", "Connector connection test failed.", 502);
  }
}

export async function grantConnectorToSession(input: {
  orgId: string;
  editorSessionId: string;
  taskId?: string | null;
  accountId: string;
  serviceKey?: string;
  scopes?: string[];
  expiresAt?: string;
  actorUserId: string | null;
}): Promise<Record<string, unknown>> {
  const store = getStore();
  const account = await store.getOne<Record<string, unknown>>("gateway_connector_accounts", { id: input.accountId, org_id: input.orgId });
  if (!account) throw new AppError("NOT_FOUND", "Connector account not found.", 404);
  if (account.status !== "connected") throw new AppError("REAUTH_REQUIRED", `Connector account is ${String(account.status)}. Reconnect before granting.`, 401);
  const serviceKey = input.serviceKey ?? String(account.service_key);
  if (serviceKey !== String(account.service_key)) throw new AppError("VALIDATION_ERROR", "Grant service does not match connector account.", 400);
  const adapter = await resolveConnectorAdapterForOrg(input.orgId, serviceKey);
  if (!adapter) throw new AppError("CONNECTOR_NOT_CONFIGURED", `${serviceKey} is not connectable.`, 503);
  const allowedOps = adapter.operations.map((op) => op.key);
  const scopes = input.scopes && input.scopes.length > 0 ? input.scopes : allowedOps;
  const invalid = scopes.filter((scope) => !allowedOps.includes(scope));
  if (invalid.length > 0) throw new AppError("VALIDATION_ERROR", `Grant requests unsupported operation(s): ${invalid.join(", ")}`, 400);
  const expiresAt = input.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000).toISOString();
  if (Date.parse(expiresAt) <= Date.now()) throw new AppError("VALIDATION_ERROR", "Grant expiry must be in the future.", 400);
  const grant = await store.insertRow("gateway_connector_grants", {
    org_id: input.orgId,
    editor_session_id: input.editorSessionId,
    task_id: input.taskId ?? null,
    connector_account_id: input.accountId,
    service_key: serviceKey,
    scopes,
    expires_at: expiresAt,
    issued_by: input.actorUserId,
    metadata: {},
  });
  await insertGatewayEvent({ orgId: input.orgId, serviceKey, accountId: input.accountId, grantId: String(grant.id), eventType: "grant.issued", detail: { editorSessionId: input.editorSessionId, scopes } });
  return {
    id: grant.id,
    connector_grant_id: grant.id,
    capabilityHandle: `connector_grant:${String(grant.id)}`,
    serviceKey,
    editorSessionId: input.editorSessionId,
    scopes: grant.scopes,
    expiresAt: grant.expires_at,
    createdAt: grant.created_at,
  };
}

export async function listConnectorGrants(input: { orgId: string; editorSessionId: string }): Promise<Array<Record<string, unknown>>> {
  const rows = await getStore().list<Record<string, unknown>>("gateway_connector_grants", { org_id: input.orgId, editor_session_id: input.editorSessionId }, { orderBy: "created_at", ascending: false, limit: 100 });
  const now = Date.now();
  return rows.map((row) => ({
    ...row,
    active: !row.revoked_at && Date.parse(String(row.expires_at)) > now,
    capabilityHandle: `connector_grant:${String(row.id)}`,
  }));
}

export async function revokeConnectorGrant(input: { orgId: string; grantId: string; actorUserId: string | null; reason: string }): Promise<Record<string, unknown>> {
  const store = getStore();
  const grant = await store.getOne<Record<string, unknown>>("gateway_connector_grants", { id: input.grantId, org_id: input.orgId });
  if (!grant) throw new AppError("NOT_FOUND", "Connector grant not found.", 404);
  const now = new Date().toISOString();
  const updated = (await store.updateRows("gateway_connector_grants", { id: input.grantId }, { revoked_at: now }))[0] ?? grant;
  await insertGatewayEvent({ orgId: input.orgId, serviceKey: String(grant.service_key), accountId: String(grant.connector_account_id), grantId: input.grantId, eventType: "grant.revoked", detail: { reason: input.reason } });
  return updated;
}

export async function revokeAccountGrants(input: { orgId: string; accountId: string; actorUserId: string | null; reason: string }): Promise<number> {
  const grants = await getStore().list<Record<string, unknown>>("gateway_connector_grants", { org_id: input.orgId, connector_account_id: input.accountId }, { limit: 500 });
  let count = 0;
  for (const grant of grants) {
    if (grant.revoked_at) continue;
    await revokeConnectorGrant({ orgId: input.orgId, grantId: String(grant.id), actorUserId: input.actorUserId, reason: input.reason });
    count += 1;
  }
  return count;
}

async function refreshAccountCredentials(input: { orgId: string; account: Record<string, unknown>; actorUserId?: string | null; fetchImpl?: FetchLike }): Promise<GatewayCredential> {
  const store = getStore();
  const adapter = await resolveConnectorAdapterForOrg(input.orgId, String(input.account.service_key));
  if (!adapter?.refresh) {
    await store.updateRows("gateway_connector_accounts", { id: input.account.id }, { status: "reauth_required", last_error: "OAuth token expired and no refresh handler is configured.", updated_at: new Date().toISOString() });
    throw new AppError("REAUTH_REQUIRED", `Connector ${String(input.account.service_key)} requires re-authorization.`, 401, { code: "REAUTH_REQUIRED" });
  }
  try {
    const plaintext = await readVaultSecret({ orgId: input.orgId, recordId: String(input.account.vault_record_id), actorUserId: input.actorUserId ?? null });
    const credentials = JSON.parse(plaintext) as GatewayCredential;
    const refreshed = await adapter.refresh(credentials, input.fetchImpl ? { fetchImpl: input.fetchImpl } : {});
    adapter.validateCredentials(refreshed);
    const newVault = await writeVaultSecret({
      orgId: input.orgId,
      service: String(input.account.service_key),
      alias: String(input.account.alias),
      credentialType: String(input.account.auth_type ?? "oauth"),
      plaintext: JSON.stringify(refreshed),
      actorUserId: input.actorUserId ?? null,
    });
    const now = new Date().toISOString();
    await store.updateRows("connector_vault_records", { id: input.account.vault_record_id }, { status: "rotated", rotated_at: now });
    const metadata = { ...((input.account.metadata as Record<string, unknown> | undefined) ?? {}), tokenExpiresAt: refreshed.expiresAt ?? null };
    await store.updateRows("gateway_connector_accounts", { id: input.account.id }, { vault_record_id: newVault.id, status: "connected", last_error: null, metadata, updated_at: now });
    input.account.vault_record_id = newVault.id;
    input.account.metadata = metadata;
    await insertGatewayEvent({ orgId: input.orgId, serviceKey: String(input.account.service_key), accountId: String(input.account.id), eventType: "token.refreshed", detail: {} });
    return refreshed;
  } catch (error) {
    await store.updateRows("gateway_connector_accounts", { id: input.account.id }, { status: "reauth_required", last_error: error instanceof Error ? error.message.slice(0, 300) : "token refresh failed", updated_at: new Date().toISOString() });
    await insertGatewayEvent({ orgId: input.orgId, serviceKey: String(input.account.service_key), accountId: String(input.account.id), eventType: "token.refresh_failed", status: "error", errorCode: "REAUTH_REQUIRED", detail: {} });
    throw new AppError("REAUTH_REQUIRED", "Connector token refresh failed. Reconnect the integration.", 401, { code: "REAUTH_REQUIRED" });
  }
}

export async function executeConnectorOperation(input: {
  orgId: string;
  editorSessionId: string;
  grantId: string;
  serviceKey: string;
  operation: string;
  input?: Record<string, unknown>;
  taskId?: string | null;
  assertFeature?: (featureKey: string) => Promise<void>;
  fetchImpl?: FetchLike;
  actorUserId?: string | null;
}): Promise<{ connector_grant_id: string; serviceKey: string; operation: string; result: Record<string, unknown> }> {
  const store = getStore();
  const catalog = await getConnectorCatalogEntry(input.serviceKey);
  if (!catalog) throw new AppError("CONNECTOR_NOT_CONFIGURED", `Unknown connector "${input.serviceKey}".`, 503);
  // Entitlement gate runs before touching any grant or secret so plan denials are uniform.
  if (input.assertFeature) await input.assertFeature(catalog.required_feature_key);
  if (!catalog.adapter_available || catalog.status !== "available") {
    throw new AppError("CONNECTOR_NOT_CONFIGURED", `${input.serviceKey} is coming soon and cannot be called.`, 503);
  }
  const adapter = await resolveConnectorAdapterForOrg(input.orgId, input.serviceKey);
  if (!adapter) throw new AppError("CONNECTOR_NOT_CONFIGURED", `${input.serviceKey} has no adapter.`, 503);
  const grant = await store.getOne<Record<string, unknown>>("gateway_connector_grants", {
    id: input.grantId,
    org_id: input.orgId,
    editor_session_id: input.editorSessionId,
    service_key: input.serviceKey,
  });
  if (!grant || grant.revoked_at || Date.parse(String(grant.expires_at)) <= Date.now()) {
    throw new AppError("GRANT_REQUIRED", `A valid session connector grant for ${input.serviceKey} is required.`, 403, { code: "GRANT_REQUIRED" });
  }
  const scopes = Array.isArray(grant.scopes) ? grant.scopes.map(String) : [];
  if (!scopes.includes(input.operation)) {
    throw new AppError("GRANT_REQUIRED", `Session grant does not include operation "${input.operation}".`, 403, { code: "GRANT_REQUIRED" });
  }
  if (!adapter.operations.some((op) => op.key === input.operation)) {
    throw new AppError("VALIDATION_ERROR", `Unsupported connector operation "${input.operation}".`, 400);
  }
  const account = await store.getOne<Record<string, unknown>>("gateway_connector_accounts", { id: grant.connector_account_id, org_id: input.orgId });
  if (!account) throw new AppError("GRANT_REQUIRED", "Connector account for this grant no longer exists.", 403);
  if (account.status === "reauth_required") throw new AppError("REAUTH_REQUIRED", `${input.serviceKey} requires re-authorization.`, 401, { code: "REAUTH_REQUIRED" });
  if (account.status !== "connected") throw new AppError("GRANT_REQUIRED", `Connector account is ${String(account.status)}.`, 403);
  let credentials: GatewayCredential;
  const tokenExpiresAt = typeof (account.metadata as Record<string, unknown> | undefined)?.tokenExpiresAt === "string" ? Date.parse(String((account.metadata as Record<string, unknown>).tokenExpiresAt)) : null;
  if (tokenExpiresAt !== null && tokenExpiresAt <= Date.now() + 60_000) {
    credentials = await refreshAccountCredentials({ orgId: input.orgId, account, actorUserId: input.actorUserId ?? null, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) });
  } else {
    const plaintext = await readVaultSecret({ orgId: input.orgId, recordId: String(account.vault_record_id), actorUserId: input.actorUserId ?? null });
    try {
      credentials = JSON.parse(plaintext) as GatewayCredential;
    } catch {
      throw new AppError("CONNECTOR_AUTH_REQUIRED", "Stored credential is malformed. Reconnect this integration.", 401);
    }
  }
  try {
    const result = await adapter.execute(credentials, input.operation, input.input ?? {}, input.fetchImpl ? { fetchImpl: input.fetchImpl } : {});
    const safeResult = sanitizeObject(result) as Record<string, unknown>;
    await insertGatewayEvent({ orgId: input.orgId, serviceKey: input.serviceKey, accountId: String(account.id), grantId: input.grantId, eventType: "operation.executed", detail: { operation: input.operation, taskId: input.taskId ?? null } });
    await store.writeAudit({
      org_id: input.orgId,
      actor_user_id: input.actorUserId ?? null,
      action: "gateway.connector.operation_executed",
      resource_type: "gateway_connector_grant",
      resource_id: input.grantId,
      metadata: { serviceKey: input.serviceKey, operation: input.operation },
    });
    return { connector_grant_id: input.grantId, serviceKey: input.serviceKey, operation: input.operation, result: safeResult };
  } catch (error) {
    await insertGatewayEvent({ orgId: input.orgId, serviceKey: input.serviceKey, accountId: String(account.id), grantId: input.grantId, eventType: "operation.failed", status: "error", errorCode: error instanceof AppError ? error.code : "PROVIDER_ERROR", detail: { operation: input.operation } });
    throw error instanceof AppError ? error : new AppError("PROVIDER_ERROR", "Connector operation failed closed.", 502);
  }
}

/* ------------------------------------------------------------------ */
/* Custom REST connectors and custom MCP servers                      */
/* ------------------------------------------------------------------ */

export interface CustomConnectorOperation {
  key: string;
  method?: "GET" | "POST";
  path: string;
  description?: string;
}

function validateCustomBaseUrl(raw: string): { baseUrl: string; host: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Custom connector baseUrl must be a valid URL.", 400);
  }
  if (url.protocol !== "https:") throw new AppError("VALIDATION_ERROR", "Custom connector baseUrl must use https.", 400);
  if (url.username || url.password || url.search || url.hash) {
    throw new AppError("VALIDATION_ERROR", "Custom connector baseUrl cannot include credentials, query or fragment.", 400);
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  const blocked =
    /^(localhost|0\.|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i.test(host) ||
    host === "::1" || host === "::" ||
    (host.includes(":") && (/^(fc|fd|fe[89ab]|ff|::ffff:|::\d|::[0-9a-f]{1,4}:|64:ff9b|2001:db8|2001:0?:|2002:|100::)/i.test(host) || !/^[23][0-9a-f]{3}:/i.test(host))) ||
    /(^|\.)(internal|local|localhost)$/i.test(host) ||
    host === "metadata" ||
    host === "metadata.azure.com" ||
    /^metadata\./i.test(host) ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host) ||
    /^0\d+\./.test(host);
  if (blocked) throw new AppError("VALIDATION_ERROR", "Custom connector baseUrl cannot target private, loopback, link-local or metadata addresses.", 400);
  return { baseUrl: url.toString().replace(/\/$/, ""), host };
}

export function createCustomRestAdapter(definition: { key: string; name: string; baseUrl: string; authType: string; operations: CustomConnectorOperation[]; allowedHosts: string[] }): ConnectorAdapter {
  const { baseUrl, host } = validateCustomBaseUrl(definition.baseUrl);
  const allowedHosts = definition.allowedHosts.length > 0 ? definition.allowedHosts : [host];
  if (!allowedHosts.includes(host)) throw new AppError("VALIDATION_ERROR", "Custom connector host must be listed in allowedHosts.", 400);
  return {
    serviceKey: definition.key,
    kind: "custom",
    operations: definition.operations.map((op) => ({ key: op.key, description: op.description ?? `${op.method ?? "GET"} ${op.path}`, risk: 30 })),
    validateCredentials(credentials) {
      if (definition.authType === "api_key") {
        const key = credentials.apiKey;
        if (typeof key !== "string" || key.trim().length < 4) throw new AppError("VALIDATION_ERROR", "Custom connector requires an apiKey credential.", 400);
      }
    },
    async testConnection(credentials, ctx) {
      validateCustomBaseUrl(baseUrl);
      const headers = customHeaders(definition.authType, credentials);
      const response = await safeFetch(ctx.fetchImpl, baseUrl, { method: "GET", headers }, definition.name);
      if (!response.ok) throw new AppError("PROVIDER_ERROR", `${definition.name} connection test failed with HTTP ${response.status}.`, 502);
      return { ok: true, label: `${definition.name} verified` };
    },
    async execute(credentials, operation, input, ctx) {
      const ops = definition.operations;
      const op = ops.find((candidate) => candidate.key === operation);
      if (!op) throw new AppError("VALIDATION_ERROR", `Unsupported custom connector operation "${operation}".`, 400);
      const target = new URL(`${baseUrl}${op.path.startsWith("/") ? op.path : `/${op.path}`}`);
      if (target.protocol !== "https:" || !allowedHosts.includes(target.hostname)) {
        throw new AppError("EGRESS_DENIED", "Custom connector target host is not allowed.", 403);
      }
      const method = op.method ?? "GET";
      const init: RequestInit = { method, headers: { ...customHeaders(definition.authType, credentials), Accept: "application/json" } };
      if (method === "POST") {
        init.body = JSON.stringify(input);
        (init.headers as Record<string, string>)["Content-Type"] = "application/json";
      }
      const response = await safeFetch(ctx.fetchImpl, target.toString(), init, definition.name);
      if (!response.ok) throw new AppError("PROVIDER_ERROR", `${definition.name} operation failed with HTTP ${response.status}.`, 502);
      const json = (await response.json().catch(() => ({}))) as unknown;
      return { provider: definition.key, operation, result: sanitizeObject(json) };
    },
  };
}

function customHeaders(authType: string, credentials: GatewayCredential): Record<string, string> {
  if (authType === "api_key" && typeof credentials.apiKey === "string") {
    return { "X-API-Key": credentials.apiKey, Authorization: `Bearer ${credentials.apiKey}` };
  }
  return {};
}

export async function createCustomConnector(input: {
  orgId: string;
  actorUserId: string | null;
  key: string;
  name: string;
  baseUrl: string;
  authType?: string;
  operations: CustomConnectorOperation[];
  allowedHosts?: string[];
  assertFeature?: (featureKey: string) => Promise<void>;
}): Promise<Record<string, unknown>> {
  if (input.assertFeature) await input.assertFeature(CONNECTOR_FEATURES.custom);
  const key = input.key.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,60}$/.test(key)) throw new AppError("VALIDATION_ERROR", "Custom connector key must be lowercase alphanumeric with dashes/underscores.", 400);
  if (RESERVED_CONNECTOR_KEYS.has(key)) throw new AppError("VALIDATION_ERROR", `Connector key "${key}" is reserved for a built-in provider.`, 400);
  if (!Array.isArray(input.operations) || input.operations.length === 0) {
    throw new AppError("VALIDATION_ERROR", "At least one documented operation is required for a custom connector.", 400);
  }
  const { host } = validateCustomBaseUrl(input.baseUrl);
  const allowedHosts = input.allowedHosts && input.allowedHosts.length > 0 ? input.allowedHosts : [host];
  if (!allowedHosts.includes(host)) throw new AppError("VALIDATION_ERROR", "allowedHosts must include the base URL host.", 400);
  for (const op of input.operations) {
    if (!/^[a-z0-9][a-z0-9_.-]{1,60}$/i.test(op.key)) throw new AppError("VALIDATION_ERROR", `Invalid operation key "${op.key}".`, 400);
    if (!op.path.startsWith("/")) throw new AppError("VALIDATION_ERROR", "Custom connector operation paths must start with '/'.", 400);
  }
  // Validate adapter construction up-front.
  createCustomRestAdapter({ key, name: input.name, baseUrl: input.baseUrl, authType: input.authType ?? "api_key", operations: input.operations, allowedHosts });
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("custom_connector_definitions", { org_id: input.orgId, key });
  const payload = {
    org_id: input.orgId,
    key,
    name: input.name.trim(),
    base_url: input.baseUrl.replace(/\/$/, ""),
    auth_type: input.authType ?? "api_key",
    operations: input.operations,
    allowed_hosts: allowedHosts,
    status: "coming_soon",
    created_by: input.actorUserId,
    metadata: {},
    updated_at: new Date().toISOString(),
  };
  if (existing) {
    const updated = (await store.updateRows("custom_connector_definitions", { id: existing.id }, payload))[0];
    return updated ?? existing;
  }
  return store.insertRow("custom_connector_definitions", { ...payload, created_at: new Date().toISOString() });
}

export async function testCustomConnectorDefinition(input: { orgId: string; key: string; credentials: GatewayCredential; fetchImpl?: FetchLike; actorUserId?: string | null }): Promise<Record<string, unknown>> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("custom_connector_definitions", { org_id: input.orgId, key: input.key });
  if (!row) throw new AppError("NOT_FOUND", "Custom connector not found.", 404);
  const adapter = createCustomRestAdapter({
    key: String(row.key),
    name: String(row.name),
    baseUrl: String(row.base_url),
    authType: String(row.auth_type ?? "api_key"),
    operations: Array.isArray(row.operations) ? (row.operations as CustomConnectorOperation[]) : [],
    allowedHosts: Array.isArray(row.allowed_hosts) ? row.allowed_hosts.map(String) : [],
  });
  adapter.validateCredentials(input.credentials);
  const result = await adapter.testConnection(input.credentials, input.fetchImpl ? { fetchImpl: input.fetchImpl } : {});
  if (!result.ok) throw new AppError("PROVIDER_ERROR", "Custom connector connection test failed.", 502);
  const updated = (await store.updateRows("custom_connector_definitions", { id: row.id }, { status: "available", updated_at: new Date().toISOString(), metadata: { ...((row.metadata as Record<string, unknown> | undefined) ?? {}), testedAt: new Date().toISOString() } }))[0];
  await insertGatewayEvent({ orgId: input.orgId, serviceKey: input.key, eventType: "custom_connector.tested", detail: { ok: true } });
  return updated ?? row;
}

export async function listCustomConnectors(orgId: string): Promise<Array<Record<string, unknown>>> {
  return getStore().list<Record<string, unknown>>("custom_connector_definitions", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 });
}

export async function createCustomMcpServer(input: {
  orgId: string;
  actorUserId: string | null;
  key: string;
  name: string;
  serverUrl: string;
  transport?: string;
  authType?: string;
  tools?: string[];
  assertFeature?: (featureKey: string) => Promise<void>;
}): Promise<Record<string, unknown>> {
  if (input.assertFeature) await input.assertFeature(CONNECTOR_FEATURES.custom);
  const { baseUrl } = validateCustomBaseUrl(input.serverUrl);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("custom_mcp_servers", { org_id: input.orgId, key: input.key });
  if (existing) throw new AppError("CONFLICT", "Custom MCP server key already exists.", 409);
  return store.insertRow("custom_mcp_servers", {
    org_id: input.orgId,
    key: input.key.trim().toLowerCase(),
    name: input.name.trim(),
    server_url: baseUrl,
    transport: input.transport ?? "streamable_http",
    auth_type: input.authType ?? "api_key",
    tools: input.tools ?? [],
    // No live MCP transport runtime is configured in this build: fail closed as coming soon.
    status: "coming_soon",
    created_by: input.actorUserId,
    metadata: { connectable: false, reason: "remote MCP runtime unavailable" },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}

export async function listCustomMcpServers(orgId: string): Promise<Array<Record<string, unknown>>> {
  return getStore().list<Record<string, unknown>>("custom_mcp_servers", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 });
}

export async function listMcpRegistry(): Promise<Array<Record<string, unknown>>> {
  const rows = await getStore().list<Record<string, unknown>>("mcp_registry_entries", {}, { orderBy: "name", ascending: true, limit: 100 });
  return rows.map((row) => ({ ...row, connectable: false, status: "coming_soon" }));
}
