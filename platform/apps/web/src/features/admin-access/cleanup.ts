import { getStore, type BaseStore } from "@getlayers/db";

export const ADMIN_ACCESS_ATTEMPTS_RETENTION_DAYS = 90;

export interface CleanupAdminAccessAttemptsResult {
  deleted: number;
  cutoff: string;
  scanned: number;
}

/** Deletes admin_access_attempts rows older than 90 days (Phase 20 worker job). */
export async function cleanupAdminAccessAttempts(input: {
  retentionDays?: number;
  now?: number;
  store?: BaseStore;
} = {}): Promise<CleanupAdminAccessAttemptsResult> {
  const store = input.store ?? getStore();
  const retentionDays = input.retentionDays ?? ADMIN_ACCESS_ATTEMPTS_RETENTION_DAYS;
  const now = input.now ?? Date.now();
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
  const rows = await store.list<Record<string, unknown>>("admin_access_attempts", {}, { orderBy: "created_at", ascending: true, limit: 100_000 });
  const staleIds = rows
    .filter((row) => {
      const created = Date.parse(String(row.created_at ?? ""));
      return Number.isFinite(created) && created < cutoff;
    })
    .map((row) => row.id)
    .filter((id): id is string | number => typeof id === "string" || typeof id === "number");
  if (staleIds.length === 0) {
    return { deleted: 0, cutoff: new Date(cutoff).toISOString(), scanned: rows.length };
  }
  const deleted = await store.deleteRows("admin_access_attempts", { id: staleIds });
  return { deleted, cutoff: new Date(cutoff).toISOString(), scanned: rows.length };
}
