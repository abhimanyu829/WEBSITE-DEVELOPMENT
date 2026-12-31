import { getStore, type BaseStore } from "@getlayers/db";
import { getAdminTotpConfig } from "../config";
import { hashSessionToken } from "../crypto/hash-token";
import { recordEvent } from "../audit/record-event";
import type { AdminTotpSession, AdminTotpSessionRow } from "../types";

export interface ValidateSessionOptions {
  store?: BaseStore;
  now?: Date;
  /** When false, validates without touching last_activity / sliding expiry. */
  touch?: boolean;
}

function toSession(row: AdminTotpSessionRow): AdminTotpSession {
  return {
    id: row.id,
    enrollmentId: row.enrollment_id,
    email: row.email,
    deviceFingerprintHash: row.device_fingerprint_hash,
    createdAt: new Date(row.created_at),
    lastActivityAt: new Date(row.last_activity_at),
    expiresAt: new Date(row.expires_at),
    absoluteExpiresAt: new Date(row.absolute_expires_at),
  };
}

/**
 * Validates a raw session token. Returns null on any failure (never throws)
 * so middleware/handlers can fail closed cleanly. On success the sliding
 * expiry is extended up to the absolute cap and `session_refreshed` recorded.
 */
export async function validateSession(rawToken: string | null | undefined, opts: ValidateSessionOptions = {}): Promise<AdminTotpSession | null> {
  if (!rawToken || typeof rawToken !== "string") return null;
  try {
    const store = opts.store ?? getStore();
    const now = opts.now ?? new Date();
    const nowMs = now.getTime();
    const config = getAdminTotpConfig();
    const hash = hashSessionToken(rawToken);
    const row = await store.getOne<AdminTotpSessionRow>("admin_totp_sessions", { session_token_hash: hash });
    if (!row) return null;
    if (row.revoked_at) return null;
    const absoluteMs = Date.parse(row.absolute_expires_at);
    const expiresMs = Date.parse(row.expires_at);
    if (!Number.isFinite(absoluteMs) || !Number.isFinite(expiresMs)) return null;
    if (absoluteMs <= nowMs || expiresMs <= nowMs) {
      await recordEvent(
        {
          enrollmentId: row.enrollment_id,
          email: row.email,
          eventType: "session_expired",
          reason: absoluteMs <= nowMs ? "absolute_ttl" : "sliding_ttl",
          deviceFingerprintHash: row.device_fingerprint_hash,
        },
        { store, now },
      );
      return null;
    }
    if (opts.touch === false) return toSession(row);

    const newExpiresMs = Math.min(nowMs + config.slidingMinutes * 60 * 1000, absoluteMs);
    const previousActivityMs = Date.parse(row.last_activity_at);
    const changedExpiry = newExpiresMs > expiresMs + 1000;
    const changedActivity = !Number.isFinite(previousActivityMs) || nowMs - previousActivityMs >= 60_000;
    let updated = row;
    if (changedExpiry || changedActivity) {
      const patch = {
        last_activity_at: now.toISOString(),
        expires_at: new Date(Math.max(newExpiresMs, expiresMs)).toISOString(),
      };
      const rows = await store.updateRows("admin_totp_sessions", { id: row.id, revoked_at: null }, patch);
      updated = (rows[0] as AdminTotpSessionRow | undefined) ?? { ...row, ...patch };
      if (changedExpiry) {
        await recordEvent(
          {
            enrollmentId: row.enrollment_id,
            email: row.email,
            eventType: "session_refreshed",
            reason: "sliding_ttl_extended",
            deviceFingerprintHash: row.device_fingerprint_hash,
          },
          { store, now },
        );
      }
    }
    return toSession(updated);
  } catch {
    return null;
  }
}
