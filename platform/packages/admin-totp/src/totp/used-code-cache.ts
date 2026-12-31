import { getStore, type BaseStore } from "@getlayers/db";
import { hashUsedCode } from "../crypto/hash-token";
import type { AdminTotpUsedCodeRow } from "../types";

const USED_CODE_TTL_MS = 90_000;

export interface UsedCodeCacheOptions {
  store?: BaseStore;
  now?: Date;
}

/**
 * Checks whether a TOTP code has already been used for this enrollment and,
 * if fresh, records it atomically enough for the active store. A code is valid
 * for one use only; TTL 90 seconds covers the 30s period plus ±1 drift window.
 */
export async function isCodeReplayed(enrollmentId: string, code: string, opts: UsedCodeCacheOptions = {}): Promise<boolean> {
  const store = opts.store ?? getStore();
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const codeHash = hashUsedCode(enrollmentId, code);
  const existing = await store.list<AdminTotpUsedCodeRow>("admin_totp_used_codes", { enrollment_id: enrollmentId, code_hash: codeHash });
  for (const row of existing) {
    const expiresMs = Date.parse(row.expires_at);
    if (Number.isFinite(expiresMs) && expiresMs > nowMs) return true;
  }
  if (existing.length > 0) {
    await store.deleteRows("admin_totp_used_codes", { enrollment_id: enrollmentId, code_hash: codeHash });
  }
  try {
    await store.insertRow("admin_totp_used_codes", {
      enrollment_id: enrollmentId,
      code_hash: codeHash,
      used_at: now.toISOString(),
      expires_at: new Date(nowMs + USED_CODE_TTL_MS).toISOString(),
    });
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/duplicate key|23505|unique/i.test(message)) return true;
    throw error;
  }
}

export async function pruneUsedCodes(opts: UsedCodeCacheOptions = {}): Promise<number> {
  const store = opts.store ?? getStore();
  const nowMs = (opts.now ?? new Date()).getTime();
  const rows = await store.list<AdminTotpUsedCodeRow>("admin_totp_used_codes", {});
  let removed = 0;
  for (const row of rows) {
    const expiresMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
      await store.deleteRows("admin_totp_used_codes", { enrollment_id: row.enrollment_id, code_hash: row.code_hash });
      removed += 1;
    }
  }
  return removed;
}
