import { randomBytes, randomUUID } from "node:crypto";
import { getStore, type BaseStore } from "@getlayers/db";
import { getAdminTotpConfig } from "../config";
import { hashSessionToken } from "../crypto/hash-token";
import { isValidFingerprint, normalizeFingerprint } from "../device/verify-fingerprint";
import { recordEvent } from "../audit/record-event";
import { TotpError } from "../errors";
import type { AdminTotpSession, AdminTotpSessionRow } from "../types";

export interface CreateSessionOptions {
  store?: BaseStore;
  now?: Date;
}

export interface CreateSessionResult {
  rawToken: string;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  session: AdminTotpSession;
}

/** Creates a 256-bit random session token, stores only its SHA-256 hash, and records an audit event. */
export async function createSession(
  enrollmentId: string,
  email: string,
  fingerprint: string,
  ip: string | null,
  userAgent: string | null,
  opts: CreateSessionOptions = {},
): Promise<CreateSessionResult> {
  if (!isValidFingerprint(fingerprint)) {
    throw new TotpError("INVALID_DEVICE", "Verification failed. Please check your authenticator app and try again.");
  }
  const store = opts.store ?? getStore();
  const now = opts.now ?? new Date();
  const config = getAdminTotpConfig();
  const normalizedFingerprint = normalizeFingerprint(fingerprint);
  const rawToken = randomBytes(32).toString("base64url");
  const sessionTokenHash = hashSessionToken(rawToken);
  const nowMs = now.getTime();
  const expiresAt = new Date(nowMs + config.slidingMinutes * 60 * 1000);
  const absoluteExpiresAt = new Date(nowMs + config.absoluteMinutes * 60 * 1000);
  const row: AdminTotpSessionRow = {
    id: randomUUID(),
    enrollment_id: enrollmentId,
    email: email.trim().toLowerCase(),
    session_token_hash: sessionTokenHash,
    device_fingerprint_hash: normalizedFingerprint,
    ip_address: ip,
    user_agent: userAgent,
    created_at: now.toISOString(),
    last_activity_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
    absolute_expires_at: absoluteExpiresAt.toISOString(),
    revoked_at: null,
    revoked_reason: null,
  };
  await store.insertRow("admin_totp_sessions", row as unknown as Record<string, unknown>);
  await recordEvent(
    {
      enrollmentId,
      email: row.email,
      eventType: "session_created",
      ipAddress: ip,
      userAgent,
      deviceFingerprintHash: normalizedFingerprint,
    },
    { store, now },
  );
  return {
    rawToken,
    expiresAt,
    absoluteExpiresAt,
    session: {
      id: row.id,
      enrollmentId: row.enrollment_id,
      email: row.email,
      deviceFingerprintHash: row.device_fingerprint_hash,
      createdAt: new Date(row.created_at),
      lastActivityAt: new Date(row.last_activity_at),
      expiresAt,
      absoluteExpiresAt,
    },
  };
}
