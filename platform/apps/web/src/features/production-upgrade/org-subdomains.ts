import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import {
  acquireSlugLock,
  allocateSubdomainCandidate,
  buildSubdomainEvent,
  releaseSlugLock,
  type SlugLockRow,
} from "@getlayers/subdomains";
import { ensureProductionUpgradeSeed } from "./bootstrap";

let allocationTail: Promise<unknown> = Promise.resolve();

function withAllocationQueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = allocationTail.then(fn, fn);
  allocationTail = run.catch(() => undefined);
  return run;
}

function slugLockStore() {
  const store = getStore();
  return {
    async listLocks(slug: string): Promise<SlugLockRow[]> {
      return store.list<SlugLockRow>("slug_locks", { slug }, { limit: 20 });
    },
    async insertLock(row: SlugLockRow): Promise<SlugLockRow> {
      return store.insertRow("slug_locks", row as unknown as Record<string, unknown>) as unknown as Promise<SlugLockRow>;
    },
    async updateLock(id: string, patch: Partial<SlugLockRow>): Promise<void> {
      await store.updateRows("slug_locks", { id }, patch as unknown as Record<string, unknown>);
    },
  };
}

export async function ensureOrgSubdomain(orgId: string): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  return withAllocationQueue(async () => {
    const store = getStore();
    const existing = await store.getOne<Record<string, unknown>>("org_subdomains", { org_id: orgId });
    if (existing) return existing;
    const org = await store.requireOrg(orgId);
    const [orgSubRows, routeRows, dnsRows, reservedRows] = await Promise.all([
      store.list<Record<string, unknown>>("org_subdomains", {}, { limit: 5000 }),
      store.list<Record<string, unknown>>("cloudflare_tunnel_routes", {}, { limit: 5000 }),
      store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", {}, { limit: 5000 }),
      store.list<Record<string, unknown>>("reserved_subdomains", {}, { limit: 1000 }),
    ]);
    const labelOf = (hostname: string) => hostname.trim().toLowerCase().split(".")[0] ?? "";
    const taken = Array.from(new Set([
      ...orgSubRows.map((row) => String(row.subdomain).toLowerCase()),
      ...routeRows.map((row) => labelOf(String(row.hostname ?? ""))).filter(Boolean),
      ...dnsRows.map((row) => labelOf(String(row.hostname ?? ""))).filter(Boolean),
    ]));
    const reserved = reservedRows.map((row) => String(row.slug));
    const locks = slugLockStore();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const allocated = allocateSubdomainCandidate({
        desired: String(org.slug ?? org.name ?? "workspace"),
        taken,
        reserved,
        fallback: `org-${orgId.slice(0, 8)}`,
      });
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      const acquired = await acquireSlugLock(locks, allocated.subdomain, orgId, { reason: "subdomain_allocation", expiresAt });
      if (!acquired.acquired) {
        taken.push(allocated.subdomain);
        continue;
      }
      try {
        // Re-check inside lock in case another worker inserted this org's row.
        const raced = await store.getOne<Record<string, unknown>>("org_subdomains", { org_id: orgId });
        if (raced) {
          await releaseSlugLock(locks, allocated.subdomain, orgId);
          return raced;
        }
        const conflictSub = await store.getOne<Record<string, unknown>>("org_subdomains", { subdomain: allocated.subdomain });
        const conflictRoute = await store.getOne<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname: allocated.fullDomain });
        const conflictDnsRows = await store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname: allocated.fullDomain }, { limit: 10 });
        const conflictDns = conflictDnsRows.find((r) => r.status !== "deleted");
        if (conflictSub || conflictRoute || conflictDns) {
          taken.push(allocated.subdomain);
          await releaseSlugLock(locks, allocated.subdomain, orgId);
          continue;
        }
        const row = await store.insertRow("org_subdomains", {
          org_id: orgId,
          subdomain: allocated.subdomain,
          full_domain: allocated.fullDomain,
          is_locked: true,
          plan_locked: String(org.plan ?? "free") === "free",
          status: "active",
          cloudflare_tunnel_id: null,
          previous_subdomain: allocated.collisionSuffix || allocated.adjustedForReserved ? allocated.base : null,
          metadata: { allocatedBy: "service", adjustedForReserved: allocated.adjustedForReserved, collisionSuffix: allocated.collisionSuffix },
        });
        await store.insertRow("org_subdomain_events", {
          ...buildSubdomainEvent({
            orgId,
            subdomainId: String(row.id),
            eventType: "allocated",
            details: { subdomain: allocated.subdomain, fullDomain: allocated.fullDomain, adjustedForReserved: allocated.adjustedForReserved, collisionSuffix: allocated.collisionSuffix },
          }),
        });
        await releaseSlugLock(locks, allocated.subdomain, orgId);
        return row;
      } catch (error) {
        await releaseSlugLock(locks, allocated.subdomain, orgId).catch(() => undefined);
        if (attempt === 4) throw error;
        taken.push(allocated.subdomain);
      }
    }
    throw new AppError("CAPACITY_EXHAUSTED", "Unable to allocate a unique subdomain for this workspace.", 503);
  });
}

export async function getOrgSubdomainRow(orgId: string): Promise<Record<string, unknown>> {
  return ensureOrgSubdomain(orgId);
}
