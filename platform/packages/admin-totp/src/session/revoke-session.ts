import { getStore, type BaseStore } from "@getlayers/db";
import { recordEvent } from "../audit/record-event";
import type { AdminTotpSessionRow } from "../types";

export interface RevokeSessionOptions {
  store?: BaseStore;
  now?: Date;
}

/** Revokes a single session by id. Idempotent; records session_revoked when newly revoked. */
export async function revokeSession(sessionId: string, reason: string, opts: RevokeSessionOptions = {}): Promise<boolean> {
  const store = opts.store ?? getStore();
  const now = opts.now ?? new Date();
  const row = await store.getOne<AdminTotpSessionRow>("admin_totp_sessions", { id: sessionId });
  if (!row) return false;
  if (row.revoked_at) return false;
  await store.updateRows(
    "admin_totp_sessions",
    { id: sessionId, revoked_at: null },
    { revoked_at: now.toISOString(), revoked_reason: reason },
  );
  await recordEvent(
    {
      enrollmentId: row.enrollment_id,
      email: row.email,
      eventType: "session_revoked",
      reason,
      deviceFingerprintHash: row.device_fingerprint_hash,
    },
    { store, now },
  );
  return true;
}

/** Revokes a session by its raw cookie token (used by logout/revoke API). */
export async function revokeSessionByToken(rawToken: string | null | undefined, reason: string, opts: RevokeSessionOptions = {}): Promise<boolean> {
  if (!rawToken) return false;
  const store = opts.store ?? getStore();
  const { hashSessionToken } = await import("../crypto/hash-token");
  const row = await store.getOne<AdminTotpSessionRow>("admin_totp_sessions", { session_token_hash: hashSessionToken(rawToken) });
  if (!row) return false;
  return revokeSession(row.id, reason, { store, ...(opts.now ? { now: opts.now } : {}) });
}

/** Revokes every active session belonging to an enrollment. */
export async function revokeAllSessionsForEnrollment(enrollmentId: string, reason: string, opts: RevokeSessionOptions = {}): Promise<number> {
  const store = opts.store ?? getStore();
  const now = opts.now ?? new Date();
  const rows = await store.list<AdminTotpSessionRow>("admin_totp_sessions", { enrollment_id: enrollmentId, revoked_at: null });
  let count = 0;
  for (const row of rows) {
    await store.updateRows(
      "admin_totp_sessions",
      { id: row.id, revoked_at: null },
      { revoked_at: now.toISOString(), revoked_reason: reason },
    );
    count += 1;
  }
  if (count > 0) {
    await recordEvent(
      { enrollmentId, email: rows[0]?.email ?? null, eventType: "session_revoked", reason, metadata: { revoked_sessions: count } },
      { store, now },
    );
  }
  return count;
}
