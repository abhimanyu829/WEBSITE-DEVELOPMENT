import { AppError, type PlanId } from "@getlayers/shared";
import { deriveSubdomainSlug, fullDomainFor, MAX_SUBDOMAIN_LENGTH, SUBDOMAIN_ROOT } from "./slug";
import { isReservedSlug } from "./reserved";

export interface AllocateSubdomainInput {
  desired: string | null | undefined;
  /** Existing allocated subdomains (not full domains). */
  taken: Iterable<string>;
  /** Dynamic reserved slugs from reserved_subdomains table. */
  reserved?: Iterable<string>;
  rootDomain?: string;
  fallback?: string;
}

export interface AllocatedSubdomain {
  subdomain: string;
  fullDomain: string;
  base: string;
  collisionSuffix: number | null;
  adjustedForReserved: boolean;
}

/**
 * Deterministic allocation: derive slug, avoid reserved names (`-user`), then append
 * `-2`, `-3`, ... until unique. Caller serializes concurrent allocations with slug_locks.
 */
export function allocateSubdomainCandidate(input: AllocateSubdomainInput): AllocatedSubdomain {
  const root = (input.rootDomain ?? SUBDOMAIN_ROOT).toLowerCase();
  const taken = new Set(Array.from(input.taken, (v) => String(v).toLowerCase()));
  const reserved = input.reserved ?? [];
  const fallback = input.fallback ?? "workspace";
  let base = deriveSubdomainSlug(input.desired, fallback);
  let adjustedForReserved = false;
  if (isReservedSlug(base, reserved)) {
    adjustedForReserved = true;
    base = fitLength(base, "-user");
  }
  if (taken.has(base) || isReservedSlug(base, reserved)) {
    let suffix = 2;
    while (suffix < 10_000) {
      const candidate = fitLength(base, `-${suffix}`);
      if (!taken.has(candidate) && !isReservedSlug(candidate, reserved)) {
        return { subdomain: candidate, fullDomain: fullDomainFor(candidate, root), base, collisionSuffix: suffix, adjustedForReserved };
      }
      suffix += 1;
    }
    throw new AppError("CAPACITY_EXHAUSTED", "Unable to allocate a unique subdomain for this workspace.", 503);
  }
  return { subdomain: base, fullDomain: fullDomainFor(base, root), base, collisionSuffix: null, adjustedForReserved };
}

function fitLength(base: string, suffix: string): string {
  const maxBase = Math.max(1, MAX_SUBDOMAIN_LENGTH - suffix.length);
  const trimmed = base.slice(0, maxBase).replace(/-+$/g, "") || "workspace";
  return `${trimmed}${suffix}`;
}

export function isSubdomainTaken(fullDomainOrSubdomain: string, takenFullDomains: Iterable<string>): boolean {
  const target = fullDomainOrSubdomain.toLowerCase();
  for (const item of takenFullDomains) {
    if (String(item).toLowerCase() === target) return true;
  }
  return false;
}

export type SubdomainChangeActor = "user" | "admin";

export interface SubdomainChangeCheckInput {
  actor: SubdomainChangeActor;
  plan: PlanId | string;
  isLocked: boolean;
  hasAdminOverride?: boolean;
}

export interface SubdomainChangeDecision {
  allowed: boolean;
  code?: "FEATURE_RESTRICTED" | "SUBDOMAIN_LOCKED";
  message: string;
  upgradeUrl?: string;
}

/** Free tier is always locked for self-service; unlocked paid orgs may change their own slug. */
export function checkSubdomainChangeAllowed(input: SubdomainChangeCheckInput): SubdomainChangeDecision {
  if (input.actor === "admin") return { allowed: true, message: "Admin change permitted." };
  const plan = String(input.plan);
  if (plan === "free" && !input.hasAdminOverride) {
    return {
      allowed: false,
      code: "FEATURE_RESTRICTED",
      message: "Free workspaces use a fixed locked subdomain and cannot change it. Upgrade to a paid plan or contact support.",
      upgradeUrl: `/pricing?feature=${encodeURIComponent("deployment.custom_domain")}`,
    };
  }
  if (input.isLocked && !input.hasAdminOverride) {
    return {
      allowed: false,
      code: "SUBDOMAIN_LOCKED",
      message: "This subdomain is locked. Ask a platform administrator to unlock it after upgrading.",
      upgradeUrl: `/pricing?feature=${encodeURIComponent("deployment.custom_domain")}`,
    };
  }
  return { allowed: true, message: "Subdomain change permitted." };
}

export function assertSubdomainChangeAllowed(input: SubdomainChangeCheckInput): void {
  const decision = checkSubdomainChangeAllowed(input);
  if (!decision.allowed) {
    throw new AppError(
      decision.code === "SUBDOMAIN_LOCKED" ? "FEATURE_RESTRICTED" : "FEATURE_RESTRICTED",
      decision.message,
      403,
      {
        code: decision.code ?? "FEATURE_RESTRICTED",
        reason: decision.code,
        plan: input.plan,
        actor: input.actor,
        upgradePath: decision.upgradeUrl ?? "/pricing",
      },
    );
  }
}
