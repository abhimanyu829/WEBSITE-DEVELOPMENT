import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { AppError, validateProjectPath, type ErrorCode } from "@getlayers/shared";
import { env } from "@/lib/env";

export const GATE2_PROTOCOL_VERSION = "1";
export const GATE2_PROTOCOL_HEADER = "x-abhibhi-protocol-version";
export const GATE2_TIMESTAMP_HEADER = "x-abhibhi-timestamp";
export const GATE2_SIGNATURE_HEADER = "x-abhibhi-signature";
export const GATE2_COOKIE_NAME = "__abhibhi_gate2_session";
export const GATE2_HANDOFF_PATH = "/api/auth/handoff";
export const GATE2_AUDIENCE = "deerflow-gate2";
export const GATE2_ISSUER = "abhibhi-web";
export const GATE2_HANDOFF_TTL_SECONDS = 60;
export const GATE2_MAX_CLOCK_SKEW_SECONDS = 300;
export const GATE2_MAX_HANDOFF_TOKEN_LENGTH = 4096;
export const GATE2_MAX_SYNC_FILES = 2000;
export const GATE2_MAX_FILE_BYTES = 10_000_000;

const MIN_SECRET_BYTES = 32;

export interface Gate2HandoffClaims {
  iss: string;
  aud: string;
  sub: string;
  org_id: string;
  project_id: string;
  thread_id: string;
  jti: string;
  iat: number;
  exp: number;
}

export interface MintGate2HandoffInput {
  userId: string;
  orgId: string;
  projectId: string;
  threadId: string;
  jti?: string;
  nowSeconds?: number;
  ttlSeconds?: number;
  secret?: string;
}

export interface Gate2ProjectFile {
  path: string;
  content: string;
  version?: number;
}

function secretBytes(secret: string | undefined, label: string): Buffer {
  if (!secret || Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new AppError("GATE2_DISABLED", `${label} is not configured with at least 32 bytes.`, 503);
  }
  return Buffer.from(secret, "utf8");
}

function secretCandidates(current: string | undefined, previous: string | undefined, label: string): Buffer[] {
  const out: Buffer[] = [];
  if (current) out.push(secretBytes(current, label));
  if (previous) out.push(secretBytes(previous, `${label} (previous)`));
  if (out.length === 0) throw new AppError("GATE2_DISABLED", `${label} is not configured.`, 503);
  return out;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function b64urlEncode(value: Buffer | string): string {
  const buf = typeof value === "string" ? Buffer.from(value, "utf8") : value;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecode(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new AppError("AUTH_JWT_INVALID", "Malformed handoff token.", 401);
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  return Buffer.from(padded, "base64");
}

function parseJsonPart(part: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(b64urlDecode(part).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new AppError("AUTH_JWT_INVALID", "Malformed handoff token.", 401);
  }
}

export function isGate2Enabled(): boolean {
  return env.gate2Enabled === true;
}

export function isGate2KillSwitchActive(): boolean {
  return env.gate2KillSwitch === true;
}

export function assertGate2Enabled(): void {
  if (!isGate2Enabled()) throw new AppError("GATE2_DISABLED", "Pro Editor is disabled.", 503);
  if (isGate2KillSwitchActive()) throw new AppError("KILL_SWITCH", "Pro Editor is temporarily unavailable.", 503);
}

/** Resolves and validates the handoff signing secret (optionally an explicit test secret). */
export function resolveGate2HandoffSecret(explicit?: string): Buffer {
  return secretBytes(explicit ?? env.gate2HandoffJwtSecret, "GATE2_HANDOFF_JWT_SECRET");
}

export function resolveGate2S2SSecrets(explicit?: string): Buffer[] {
  if (explicit) return [secretBytes(explicit, "GATE2_S2S_HMAC_SECRET")];
  return secretCandidates(env.gate2S2sHmacSecret, env.gate2S2sHmacSecretPrevious, "GATE2_S2S_HMAC_SECRET");
}

function handoffSigningSecrets(explicit?: string): Buffer[] {
  if (explicit) return [secretBytes(explicit, "GATE2_HANDOFF_JWT_SECRET")];
  return secretCandidates(env.gate2HandoffJwtSecret, env.gate2HandoffJwtSecretPrevious, "GATE2_HANDOFF_JWT_SECRET");
}

export function mintGate2HandoffToken(input: MintGate2HandoffInput): string {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = input.ttlSeconds ?? GATE2_HANDOFF_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > GATE2_HANDOFF_TTL_SECONDS) {
    throw new AppError("VALIDATION_ERROR", "Handoff token TTL must be between 1 and 60 seconds.", 400);
  }
  if (!input.userId || !input.orgId || !input.projectId || !input.threadId) {
    throw new AppError("VALIDATION_ERROR", "Handoff token identity fields are required.", 400);
  }
  const secret = resolveGate2HandoffSecret(input.secret);
  const header = b64urlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload: Gate2HandoffClaims = {
    iss: GATE2_ISSUER,
    aud: GATE2_AUDIENCE,
    sub: input.userId,
    org_id: input.orgId,
    project_id: input.projectId,
    thread_id: input.threadId,
    jti: input.jti ?? randomUUID(),
    iat: now,
    exp: now + ttl,
  };
  const body = b64urlEncode(JSON.stringify(payload));
  const signingInput = `${header}.${body}`;
  const signature = b64urlEncode(createHmac("sha256", secret).update(signingInput).digest());
  return `${signingInput}.${signature}`;
}

export interface VerifyGate2HandoffOptions {
  secret?: string;
  nowSeconds?: number;
  maxTtlSeconds?: number;
}

export function verifyGate2HandoffToken(token: string, options: VerifyGate2HandoffOptions = {}): Gate2HandoffClaims {
  if (!token || token.length > GATE2_MAX_HANDOFF_TOKEN_LENGTH) {
    throw new AppError("AUTH_JWT_INVALID", "Invalid handoff token.", 401);
  }
  const parts = token.split(".");
  if (parts.length !== 3) throw new AppError("AUTH_JWT_INVALID", "Invalid handoff token.", 401);
  const [encodedHeader, encodedBody, encodedSignature] = parts as [string, string, string];
  const header = parseJsonPart(encodedHeader);
  if (header.alg !== "HS256" || header.typ !== "JWT") {
    throw new AppError("AUTH_JWT_INVALID", "Unsupported handoff token algorithm.", 401);
  }
  const signingInput = `${encodedHeader}.${encodedBody}`;
  const candidates = handoffSigningSecrets(options.secret);
  const validSignature = candidates.some((secret) => safeEqual(b64urlEncode(createHmac("sha256", secret).update(signingInput).digest()), encodedSignature));
  if (!validSignature) throw new AppError("AUTH_JWT_INVALID", "Invalid handoff token signature.", 401);

  const raw = parseJsonPart(encodedBody);
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = typeof raw.exp === "number" ? raw.exp : NaN;
  const iat = typeof raw.iat === "number" ? raw.iat : NaN;
  if (!Number.isFinite(exp) || !Number.isFinite(iat)) throw new AppError("AUTH_JWT_INVALID", "Invalid handoff token claims.", 401);
  if (!Number.isInteger(exp) || !Number.isInteger(iat)) throw new AppError("AUTH_JWT_INVALID", "Invalid handoff token claims.", 401);
  if (exp <= now) throw new AppError("AUTH_JWT_EXPIRED", "Handoff token has expired.", 401);
  const maxTtl = options.maxTtlSeconds ?? GATE2_HANDOFF_TTL_SECONDS;
  if (exp - iat <= 0 || exp - iat > maxTtl || iat > now + 5) {
    throw new AppError("AUTH_JWT_INVALID", "Invalid handoff token lifetime.", 401);
  }
  if (raw.iss !== GATE2_ISSUER || raw.aud !== GATE2_AUDIENCE) {
    throw new AppError("AUTH_JWT_INVALID", "Invalid handoff token audience.", 401);
  }
  const fields = ["sub", "org_id", "project_id", "thread_id", "jti"] as const;
  for (const field of fields) {
    if (typeof raw[field] !== "string" || !(raw[field] as string).trim()) {
      throw new AppError("AUTH_JWT_INVALID", "Incomplete handoff token claims.", 401);
    }
  }
  return {
    iss: GATE2_ISSUER,
    aud: GATE2_AUDIENCE,
    sub: raw.sub as string,
    org_id: raw.org_id as string,
    project_id: raw.project_id as string,
    thread_id: raw.thread_id as string,
    jti: raw.jti as string,
    iat,
    exp,
  };
}

export function signGate2S2S(timestamp: string, rawBody: string, secret?: string): string {
  const key = secret ?? env.gate2S2sHmacSecret;
  if (!key) throw new AppError("GATE2_DISABLED", "GATE2_S2S_HMAC_SECRET is not configured.", 503);
  const keyBytes = secretBytes(key, "GATE2_S2S_HMAC_SECRET");
  return createHmac("sha256", keyBytes).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
}

export interface VerifyGate2S2SInput {
  timestamp: string | null;
  signature: string | null;
  protocolVersion: string | null;
  rawBody: string;
  nowSeconds?: number;
  maxSkewSeconds?: number;
  secret?: string;
  previousSecret?: string;
}

export function verifyGate2S2S(input: VerifyGate2S2SInput): void {
  if (input.protocolVersion !== GATE2_PROTOCOL_VERSION) {
    throw new AppError("PROTOCOL_VERSION_UNSUPPORTED", "Unsupported Abhibhi protocol version.", 426, {
      supported: [GATE2_PROTOCOL_VERSION],
    });
  }
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkew = input.maxSkewSeconds ?? GATE2_MAX_CLOCK_SKEW_SECONDS;
  if (!input.timestamp || !/^\d{1,12}$/.test(input.timestamp)) {
    throw new AppError("AUTH_HMAC_INVALID", "Missing or malformed request timestamp.", 401);
  }
  const ts = Number(input.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > maxSkew) {
    throw new AppError("AUTH_HMAC_CLOCK_SKEW", "Request timestamp is outside the allowed clock skew.", 401);
  }
  if (!input.signature || !/^[0-9a-fA-F]{64}$/.test(input.signature)) {
    throw new AppError("AUTH_HMAC_INVALID", "Missing or malformed request signature.", 401);
  }
  const provided = Buffer.from(input.signature.toLowerCase(), "hex");
  const candidates =
    input.secret || input.previousSecret
      ? [
          ...(input.secret ? [secretBytes(input.secret, "GATE2_S2S_HMAC_SECRET")] : []),
          ...(input.previousSecret ? [secretBytes(input.previousSecret, "GATE2_S2S_HMAC_SECRET (previous)")] : []),
        ]
      : resolveGate2S2SSecrets();
  if (candidates.length === 0) throw new AppError("GATE2_DISABLED", "GATE2_S2S_HMAC_SECRET is not configured.", 503);
  const message = `${input.timestamp}.${input.rawBody}`;
  const matched = candidates.some((key) => {
    const expected = createHmac("sha256", key).update(message, "utf8").digest();
    return expected.length === provided.length && timingSafeEqual(expected, provided);
  });
  if (!matched) throw new AppError("AUTH_HMAC_INVALID", "Request signature did not verify.", 401);
}

export interface Gate2S2SHeaders {
  [GATE2_PROTOCOL_HEADER]: string;
  [GATE2_TIMESTAMP_HEADER]: string;
  [GATE2_SIGNATURE_HEADER]: string;
}

export function createGate2S2SHeaders(rawBody: string, options: { timestamp?: string; secret?: string } = {}): Gate2S2SHeaders {
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
  return {
    [GATE2_PROTOCOL_HEADER]: GATE2_PROTOCOL_VERSION,
    [GATE2_TIMESTAMP_HEADER]: timestamp,
    [GATE2_SIGNATURE_HEADER]: signGate2S2S(timestamp, rawBody, options.secret),
  };
}

export function verifyGate2S2SHeaders(request: Request, rawBody: string): void {
  verifyGate2S2S({
    protocolVersion: request.headers.get(GATE2_PROTOCOL_HEADER),
    timestamp: request.headers.get(GATE2_TIMESTAMP_HEADER),
    signature: request.headers.get(GATE2_SIGNATURE_HEADER),
    rawBody,
  });
}

/** Constant-time hash helper for opaque tokens stored server-side. */
export function hashGate2OpaqueToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function assertGate2UsableSecret(secret: string | undefined, label: string): void {
  secretBytes(secret, label);
}

/**
 * Strict client path policy for Gate 2 workspace sync. Rejects traversal,
 * hidden files (.env/.git), credentials, key material and symlink traversal
 * markers before anything reaches project_files.
 */
export function isGate2SensitivePath(path: string): boolean {
  let valid = true;
  try {
    validateProjectPath(path);
  } catch {
    valid = false;
  }
  if (!valid) return true;
  const clean = path.replace(/\\/g, "/").replace(/\/+/g, "/").trim();
  const segments = clean.split("/");
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (
      lower === ".env" ||
      lower.startsWith(".env.") ||
      lower.startsWith(".env-") ||
      lower === ".git" ||
      lower === ".ssh" ||
      lower === ".aws" ||
      lower === ".gnupg" ||
      lower === ".npmrc" ||
      lower === ".netrc" ||
      lower === ".pgpass" ||
      lower === ".git-credentials" ||
      lower === "credentials" ||
      lower === "credentials.json" ||
      lower === "secrets" ||
      lower === "secrets.json" ||
      lower === "kubeconfig" ||
      lower.startsWith("service-account") ||
      lower.startsWith("service_account") ||
      /\.(pem|key|p12|pfx|jks)$/i.test(lower) ||
      lower.startsWith("id_rsa") ||
      lower.startsWith("id_ed25519") ||
      lower.startsWith("id_ecdsa") ||
      lower.startsWith("id_dsa") ||
      lower.includes("private_key") ||
      lower.includes("private-key")
    ) {
      return true;
    }
  }
  return false;
}

export function sanitizeGate2ExportFiles<T extends Gate2ProjectFile>(files: T[]): Array<{ path: string; content: string; version: number }> {
  const seen = new Set<string>();
  const out: Array<{ path: string; content: string; version: number }> = [];
  for (const file of files) {
    if (isGate2SensitivePath(file.path)) continue;
    let path: string;
    try {
      path = validateProjectPath(file.path);
    } catch {
      continue;
    }
    if (isGate2SensitivePath(path) || seen.has(path)) continue;
    if (typeof file.content !== "string" || Buffer.byteLength(file.content, "utf8") > GATE2_MAX_FILE_BYTES) continue;
    seen.add(path);
    out.push({ path, content: file.content, version: Number.isInteger(file.version) ? Number(file.version) : 1 });
  }
  return out;
}

export interface Gate2SyncFile {
  path: string;
  content: string;
}

export function validateGate2SyncFiles(files: Gate2SyncFile[]): Array<{ path: string; content: string }> {
  if (!Array.isArray(files) || files.length > GATE2_MAX_SYNC_FILES) {
    throw new AppError("VALIDATION_ERROR", `At most ${GATE2_MAX_SYNC_FILES} files may be synced at once.`, 400);
  }
  const seen = new Set<string>();
  const out: Array<{ path: string; content: string }> = [];
  for (const file of files) {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string") {
      throw new AppError("VALIDATION_ERROR", "Invalid workspace sync file.", 400);
    }
    if (Buffer.byteLength(file.content, "utf8") > GATE2_MAX_FILE_BYTES) {
      throw new AppError("VALIDATION_ERROR", `File ${file.path.slice(0, 120)} exceeds the maximum size.`, 413);
    }
    const path = validateProjectPath(file.path);
    if (isGate2SensitivePath(path)) {
      throw new AppError("VALIDATION_ERROR", `File path is not allowed: ${path.slice(0, 120)}`, 400, { code: "PATH_DENIED" });
    }
    if (seen.has(path)) throw new AppError("VALIDATION_ERROR", `Duplicate file path: ${path}`, 400);
    seen.add(path);
    out.push({ path, content: file.content });
  }
  return out;
}

export function gate2Error(code: ErrorCode, message: string, status = 400, details?: unknown): AppError {
  return new AppError(code, message, status, details);
}
