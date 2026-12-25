import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { getStore, isDemoModeAllowed } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";

export const DEFAULT_TASK_TOKEN_TTL_MS = 15 * 60 * 1000;

export interface TaskTokenPayload {
  token_id: string;
  task_id: string;
  session_id: string;
  org_id: string;
  user_id: string | null;
  agent_key: string;
  allowed_tools: string[];
  plan_key: string;
  risk_ceiling: number;
  issued_at: string;
  expires_at: string;
  key_version: number;
}

export interface VerifiedTaskToken {
  payload: TaskTokenPayload;
  row: Record<string, unknown>;
}

function baseSecret(): string {
  const configured = readEnv("AGENT_TASK_TOKEN_SECRET");
  if (configured && Buffer.byteLength(configured, "utf8") >= 32) return configured;
  const nodeEnv = readEnv("NODE_ENV");
  if (nodeEnv === "test" || (nodeEnv === "development" && isDemoModeAllowed())) return "getlayers-local-demo-task-token-signing-key";
  throw new AppError("PROVIDER_NOT_CONFIGURED", "AGENT_TASK_TOKEN_SECRET must be at least 32 bytes for task-token signing.", 503);
}

/** Each key version derives a distinct HMAC key from the configured base secret. */
export function deriveTaskTokenKey(version: number): Buffer {
  const override = readEnv(`AGENT_TASK_TOKEN_SECRET_V${version}`);
  if (override && Buffer.byteLength(override, "utf8") < 32) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", `AGENT_TASK_TOKEN_SECRET_V${version} must be at least 32 bytes.`, 503);
  }
  const base = override ?? baseSecret();
  if (version <= 1 && (override || readEnv("AGENT_TASK_TOKEN_SECRET"))) {
    return Buffer.from(base, "utf8");
  }
  return createHmac("sha256", base).update(`getlayers-task-token-key-v${version}`).digest();
}

export function signingKeyId(version: number): string {
  return `hmac:v${version}:${createHash("sha256").update(deriveTaskTokenKey(version)).digest("hex").slice(0, 24)}`;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function ensureSigningKeyMetadata(): Promise<Record<string, unknown>> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("signing_key_metadata", {}, { orderBy: "key_version", ascending: false, limit: 20 });
  const active = rows.find((row) => row.status === "active");
  if (active) return active;
  const maxVersion = rows.reduce((max, row) => Math.max(max, Number(row.key_version ?? 0)), 0);
  const version = maxVersion + 1;
  return store.insertRow("signing_key_metadata", {
    key_version: version,
    key_id: signingKeyId(version),
    algorithm: "hmac-sha256",
    status: "active",
    rotated_at: null,
    metadata: {},
  });
}

/** Rotates the signing key: old tokens verify with their embedded key_version while new tokens use the new version. */
export async function rotateTaskTokenSigningKey(input: { actorUserId: string | null; reason: string }): Promise<{ keyVersion: number; keyId: string; previousKeyVersion: number | null }> {
  const store = getStore();
  const existing = await store.list<Record<string, unknown>>("signing_key_metadata", {}, { orderBy: "key_version", ascending: false, limit: 20 });
  const currentActive = existing.find((row) => row.status === "active") ?? null;
  const maxVersion = existing.reduce((max, row) => Math.max(max, Number(row.key_version ?? 0)), 0);
  const nextVersion = maxVersion + 1;
  const now = new Date().toISOString();
  if (currentActive) {
    await store.updateRows("signing_key_metadata", { id: currentActive.id }, { status: "rotated", rotated_at: now, metadata: { ...((currentActive.metadata as Record<string, unknown> | undefined) ?? {}), rotatedBy: input.actorUserId, reason: input.reason } });
  }
  await store.insertRow("signing_key_metadata", {
    key_version: nextVersion,
    key_id: signingKeyId(nextVersion),
    algorithm: "hmac-sha256",
    status: "active",
    rotated_at: null,
    metadata: { rotatedFrom: currentActive ? Number(currentActive.key_version) : null, rotatedBy: input.actorUserId, reason: input.reason },
  });
  await store.writeAudit({
    org_id: null,
    actor_user_id: input.actorUserId,
    action: "agent.task_token.signing_key_rotated",
    resource_type: "signing_key_metadata",
    resource_id: `v${nextVersion}`,
    metadata: { from: currentActive ? Number(currentActive.key_version) : null, to: nextVersion, reason: input.reason },
  });
  return { keyVersion: nextVersion, keyId: signingKeyId(nextVersion), previousKeyVersion: currentActive ? Number(currentActive.key_version) : null };
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function signEncodedPayload(encodedPayload: string, version: number): string {
  return createHmac("sha256", deriveTaskTokenKey(version)).update(encodedPayload).digest("base64url");
}

export interface IssueTaskTokenInput {
  orgId: string;
  taskId: string;
  sessionId: string;
  userId: string | null;
  agentKey: string;
  allowedTools: string[];
  planKey: string;
  riskCeiling?: number;
  ttlMs?: number;
  metadata?: Record<string, unknown>;
}

export async function issueTaskToken(input: IssueTaskTokenInput): Promise<{ token: string; tokenId: string; expiresAt: string; keyVersion: number; payload: TaskTokenPayload }> {
  const store = getStore();
  const keyRow = await ensureSigningKeyMetadata();
  const keyVersion = Number(keyRow.key_version ?? 1);
  const tokenId = `tt_${randomUUID()}`;
  const issuedAt = new Date();
  const ttl = Math.max(1000, Math.min(input.ttlMs ?? DEFAULT_TASK_TOKEN_TTL_MS, 60 * 60 * 1000));
  const expiresAt = new Date(issuedAt.getTime() + ttl).toISOString();
  const payload: TaskTokenPayload = {
    token_id: tokenId,
    task_id: input.taskId,
    session_id: input.sessionId,
    org_id: input.orgId,
    user_id: input.userId,
    agent_key: input.agentKey,
    allowed_tools: Array.from(new Set(input.allowedTools)),
    plan_key: input.planKey,
    risk_ceiling: input.riskCeiling ?? 50,
    issued_at: issuedAt.toISOString(),
    expires_at: expiresAt,
    key_version: keyVersion,
  };
  const encoded = base64Url(JSON.stringify(payload));
  const signature = signEncodedPayload(encoded, keyVersion);
  const token = `v1.${encoded}.${signature}`;
  await store.insertRow("agent_task_tokens", {
    token_id: tokenId,
    org_id: input.orgId,
    task_id: input.taskId,
    session_id: input.sessionId,
    user_id: input.userId,
    agent_key: input.agentKey,
    allowed_tools: payload.allowed_tools,
    plan_key: input.planKey,
    risk_ceiling: payload.risk_ceiling,
    issued_at: payload.issued_at,
    expires_at: expiresAt,
    revoked_at: null,
    revoked_reason: null,
    token_hash: sha256Hex(token),
    key_version: keyVersion,
    metadata: input.metadata ?? {},
  });
  return { token, tokenId, expiresAt, keyVersion, payload };
}

function invalid(message: string, reasonCode: string): AppError {
  return new AppError("TASK_TOKEN_INVALID", message, 401, { code: reasonCode });
}

/** Verifies signature, token hash, revocation and expiry entirely outside the model. */
export async function verifyTaskToken(token: string): Promise<VerifiedTaskToken> {
  if (typeof token !== "string" || token.length < 20) throw invalid("Task token is missing or malformed.", "TOKEN_MALFORMED");
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw invalid("Task token format is invalid.", "TOKEN_MALFORMED");
  const encoded = parts[1]!;
  const providedSig = parts[2]!;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw invalid("Task token payload is not decodable.", "TOKEN_MALFORMED");
  }
  const keyVersion = Number(parsed.key_version ?? 1);
  if (!Number.isInteger(keyVersion) || keyVersion < 1) throw invalid("Task token key version is invalid.", "TOKEN_KEY_UNKNOWN");
  let expectedSig: string;
  try {
    expectedSig = signEncodedPayload(encoded, keyVersion);
  } catch {
    throw invalid("Task token signing key is unavailable.", "TOKEN_KEY_UNAVAILABLE");
  }
  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw invalid("Task token signature verification failed.", "TOKEN_SIGNATURE_INVALID");
  const tokenId = typeof parsed.token_id === "string" ? parsed.token_id : "";
  if (!tokenId) throw invalid("Task token has no token_id claim.", "TOKEN_MALFORMED");
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("agent_task_tokens", { token_id: tokenId });
  if (!row) throw invalid("Task token is not registered in the backend.", "TOKEN_UNKNOWN");
  const expectedHash = String(row.token_hash ?? "");
  const actualHash = sha256Hex(token);
  const ha = Buffer.from(actualHash);
  const hb = Buffer.from(expectedHash);
  if (ha.length !== hb.length || !timingSafeEqual(ha, hb)) throw invalid("Task token hash mismatch.", "TOKEN_HASH_MISMATCH");
  if (row.revoked_at) throw invalid("Task token has been revoked.", "TOKEN_REVOKED");
  const now = Date.now();
  if (Date.parse(String(row.expires_at)) <= now || Date.parse(String(parsed.expires_at ?? 0)) <= now) {
    throw invalid("Task token has expired.", "TOKEN_EXPIRED");
  }
  if (Number(row.key_version ?? 1) !== keyVersion) throw invalid("Task token key version mismatch.", "TOKEN_KEY_MISMATCH");
  if (String(row.org_id) !== String(parsed.org_id) || String(row.task_id) !== String(parsed.task_id) || String(row.session_id) !== String(parsed.session_id) || String(row.agent_key) !== String(parsed.agent_key)) {
    throw invalid("Task token claims do not match the stored authorization record.", "TOKEN_CLAIM_MISMATCH");
  }
  const payload: TaskTokenPayload = {
    token_id: tokenId,
    task_id: String(parsed.task_id ?? ""),
    session_id: String(parsed.session_id ?? ""),
    org_id: String(parsed.org_id ?? ""),
    user_id: typeof parsed.user_id === "string" ? parsed.user_id : null,
    agent_key: String(parsed.agent_key ?? ""),
    allowed_tools: Array.isArray(parsed.allowed_tools) ? parsed.allowed_tools.map(String) : [],
    plan_key: String(parsed.plan_key ?? ""),
    risk_ceiling: Number(parsed.risk_ceiling ?? 50),
    issued_at: String(parsed.issued_at ?? ""),
    expires_at: String(parsed.expires_at ?? ""),
    key_version: keyVersion,
  };
  return { payload, row };
}

export async function revokeTaskToken(input: { tokenId: string; orgId?: string | null; reason: string }): Promise<boolean> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("agent_task_tokens", { token_id: input.tokenId, ...(input.orgId ? { org_id: input.orgId } : {}) });
  if (!row) return false;
  if (row.revoked_at) return true;
  await store.updateRows("agent_task_tokens", { id: row.id }, { revoked_at: new Date().toISOString(), revoked_reason: input.reason });
  return true;
}

export async function revokeTaskTokensForScope(input: { orgId: string; userId?: string | null; sessionId?: string | null; taskId?: string | null; reason: string }): Promise<number> {
  const store = getStore();
  const scope: Record<string, unknown> = { org_id: input.orgId };
  if (input.sessionId) scope.session_id = input.sessionId;
  if (input.userId) scope.user_id = input.userId;
  if (input.taskId) scope.task_id = input.taskId;
  const rows = await store.list<Record<string, unknown>>("agent_task_tokens", scope, { limit: 100_000 });
  let count = 0;
  const now = new Date().toISOString();
  for (const row of rows) {
    if (row.revoked_at) continue;
    if (input.sessionId && String(row.session_id) !== input.sessionId) continue;
    if (input.userId && String(row.user_id ?? "") !== input.userId) continue;
    if (input.taskId && String(row.task_id) !== input.taskId) continue;
    await store.updateRows("agent_task_tokens", { id: row.id }, { revoked_at: now, revoked_reason: input.reason });
    count += 1;
  }
  return count;
}

export async function getTaskTokenRow(input: { orgId: string; tokenId: string }): Promise<Record<string, unknown> | null> {
  return getStore().getOne<Record<string, unknown>>("agent_task_tokens", { token_id: input.tokenId, org_id: input.orgId });
}
