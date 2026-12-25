import { randomUUID } from "node:crypto";

export interface SlugLockRow {
  id?: string;
  slug: string;
  org_id: string | null;
  reason?: string | null;
  expires_at?: string | null;
  created_by?: string | null;
  created_at?: string;
}

export interface SlugLockStorePort {
  listLocks(slug: string): Promise<SlugLockRow[]>;
  insertLock(row: SlugLockRow): Promise<SlugLockRow>;
  updateLock(id: string, patch: Partial<SlugLockRow>): Promise<void>;
}

export function isLockActive(lock: SlugLockRow, now = Date.now()): boolean {
  if (!lock.expires_at) return true;
  const expires = Date.parse(lock.expires_at);
  return Number.isNaN(expires) || expires > now;
}

export function lockRowFor(slug: string, orgId: string | null, options: { reason?: string | null; expiresAt?: string | null; createdBy?: string | null } = {}): SlugLockRow {
  return {
    id: randomUUID(),
    slug: slug.toLowerCase(),
    org_id: orgId,
    reason: options.reason ?? null,
    expires_at: options.expiresAt ?? null,
    created_by: options.createdBy ?? null,
  };
}

/**
 * Acquires (or confirms) a transactional-style lock row for a slug. With
 * Postgres the unique constraint on slug_locks.slug plus the service-level
 * retry serializes concurrent allocations; LocalStore serialises writes.
 */
export async function acquireSlugLock(
  store: SlugLockStorePort,
  slug: string,
  orgId: string | null,
  options: { reason?: string | null; expiresAt?: string | null; createdBy?: string | null } = {},
): Promise<{ acquired: boolean; lock: SlugLockRow | null; ownerOrgId: string | null }> {
  const normalized = slug.toLowerCase();
  const all = await store.listLocks(normalized);
  const active = all.filter((row) => isLockActive(row));
  const existing = active[0];
  if (existing) {
    if (orgId && existing.org_id && existing.org_id === orgId) return { acquired: true, lock: existing, ownerOrgId: existing.org_id };
    return { acquired: false, lock: existing, ownerOrgId: existing.org_id ?? null };
  }
  const expiredRow = all.find((row) => row.id && !isLockActive(row));
  if (expiredRow?.id) {
    await store.updateLock(expiredRow.id, {
      org_id: orgId,
      reason: options.reason ?? null,
      expires_at: options.expiresAt ?? null,
      created_by: options.createdBy ?? null,
    });
    return { acquired: true, lock: { ...expiredRow, org_id: orgId }, ownerOrgId: orgId };
  }
  const lock = await store.insertLock(lockRowFor(normalized, orgId, options));
  return { acquired: true, lock, ownerOrgId: orgId };
}

export async function releaseSlugLock(store: SlugLockStorePort, slug: string, orgId: string | null): Promise<void> {
  if (!orgId) return;
  const normalized = slug.toLowerCase();
  const expired = new Date(0).toISOString();
  for (const lock of await store.listLocks(normalized)) {
    if (lock.id && lock.org_id && lock.org_id === orgId) {
      await store.updateLock(lock.id, { expires_at: expired });
    }
  }
}
