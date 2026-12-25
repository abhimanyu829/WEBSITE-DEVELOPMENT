import { AppError } from "@getlayers/shared";
import { deriveSubdomainSlug, isValidSubdomainSlug, fullDomainFor, SUBDOMAIN_ROOT } from "./slug";
import { isReservedSlug } from "./reserved";

export const SUBDOMAIN_EVENT_TYPES = [
  "allocated",
  "changed_by_admin",
  "changed_by_user",
  "unlocked",
  "locked",
  "tunnel_created",
  "tunnel_revoked",
  "tunnel_recreated",
  "status_changed",
] as const;

export type SubdomainEventType = (typeof SUBDOMAIN_EVENT_TYPES)[number];

export interface SubdomainEventInput {
  orgId: string;
  subdomainId?: string | null;
  eventType: SubdomainEventType;
  actorUserId?: string | null;
  details?: Record<string, unknown>;
}

export function buildSubdomainEvent(input: SubdomainEventInput): Record<string, unknown> {
  return {
    org_id: input.orgId,
    subdomain_id: input.subdomainId ?? null,
    event_type: input.eventType,
    actor_user_id: input.actorUserId ?? null,
    details: input.details ?? {},
  };
}

export interface SubdomainRecordLike {
  id: string;
  org_id: string;
  subdomain: string;
  full_domain: string;
  is_locked: boolean;
  status?: string;
  cloudflare_tunnel_id?: string | null;
}

export function validateRequestedSubdomain(input: {
  requested: string;
  takenSubdomains: Iterable<string>;
  reserved?: Iterable<string>;
  rootDomain?: string;
}): { subdomain: string; fullDomain: string } {
  const slug = deriveSubdomainSlug(input.requested, "");
  if (!slug || !isValidSubdomainSlug(slug)) throw new AppError("VALIDATION_ERROR", "Subdomain must contain letters, numbers and single dashes.", 400);
  if (isReservedSlug(slug, input.reserved ?? [])) {
    throw new AppError("CONFLICT", `The subdomain "${slug}" is reserved.`, 409, { code: "SUBDOMAIN_RESERVED", subdomain: slug });
  }
  const taken = new Set(Array.from(input.takenSubdomains, (v) => String(v).toLowerCase()));
  if (taken.has(slug)) throw new AppError("CONFLICT", `The subdomain "${slug}" is already in use.`, 409, { code: "SUBDOMAIN_TAKEN", subdomain: slug });
  return { subdomain: slug, fullDomain: fullDomainFor(slug, input.rootDomain ?? SUBDOMAIN_ROOT) };
}

export function markTunneled(record: SubdomainRecordLike, tunnelId: string | null): Record<string, unknown> {
  return {
    cloudflare_tunnel_id: tunnelId,
    status: tunnelId ? "tunneled" : record.status ?? "active",
    updated_at: new Date().toISOString(),
  };
}
