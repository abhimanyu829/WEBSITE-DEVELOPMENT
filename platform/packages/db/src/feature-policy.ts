import { FEATURE_KEYS, FEATURE_LABELS, getPlan, type FeatureKey } from "@getlayers/shared";
import type { Filter, ListOptions } from "./primitives";

/**
 * Phase 17 database-backed policy engine.
 *
 * This resolver is additive: if a feature key is not present in
 * feature_definitions the caller falls back to Phase 3's static entitlement
 * behavior. When a feature IS registered, the deterministic precedence is:
 *
 *   1. platform-wide emergency disable (feature_rollouts.status = disabled or definition inactive)
 *   2. explicit admin restriction (revocations, negative workspace override)
 *   3. user-level override / grant
 *   4. workspace-level override
 *   5. plan-level policy (feature_plan_policies, then pinned plan_versions)
 *   6. asset-level override (only when an asset id is supplied)
 *   7. default feature status
 */

export interface PolicyRow {
  id?: string;
  created_at?: string;
  [key: string]: unknown;
}

export interface PolicyReader {
  list<T = PolicyRow>(table: string, filter?: Filter, options?: ListOptions): Promise<T[]>;
  getOne<T = PolicyRow>(table: string, filter: Filter): Promise<T | null>;
  requireOrg(orgId: string): Promise<{ id: string; plan: string }>;
}

export type PolicySource =
  | "emergency_disable"
  | "admin_restriction"
  | "user_override"
  | "workspace_override"
  | "plan_policy"
  | "asset_override"
  | "default";

export interface FeatureDenialReason {
  code: "FEATURE_RESTRICTED";
  feature: string;
  currentPlan: string;
  requiredPlans: string[];
  upgradeUrl: string;
  source: PolicySource;
}

export interface FeatureDecision {
  featureKey: string;
  registered: boolean;
  allowed: boolean;
  limit: number | null;
  used: number | null;
  remaining: number | null;
  source: PolicySource;
  currentPlan: string;
  requiredPlans: string[];
  reason: FeatureDenialReason | null;
  evaluatedAt: string;
}

export interface EvaluatePolicyInput {
  orgId: string;
  userId?: string | null;
  featureKey: string;
  operation?: string | null;
  assetId?: string | null;
  planVersion?: number | null;
  /** Simulator-only overrides, never persisted. */
  simulatedOverrides?: {
    platformDisabled?: boolean;
    userEnabled?: boolean;
    userLimit?: number | null;
    workspaceEnabled?: boolean;
    workspaceLimit?: number | null;
    planEnabled?: boolean;
    planLimit?: number | null;
    assetEnabled?: boolean | null;
  };
}

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { expires: number; value: FeatureDecision }>();

export function invalidateFeaturePolicyCache(): void {
  cache.clear();
}

function isActive(row: PolicyRow, now: number): boolean {
  const expires = typeof row.expires_at === "string" ? Date.parse(row.expires_at) : null;
  return expires === null || Number.isNaN(expires) || expires > now;
}

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function upgradeUrl(feature: string): string {
  return `/pricing?feature=${encodeURIComponent(feature)}`;
}

/** Deterministic 0-99 bucket for percentage rollouts (FNV-1a over orgId:featureKey). */
export function deterministicRolloutBucket(orgId: string, featureKey: string): number {
  const input = `${orgId}:${featureKey}`;
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % 100;
}

function toJsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

async function resolvePlanVersion(reader: PolicyReader, orgId: string, planKey: string): Promise<PolicyRow | null> {
  const pinnedEvents = await reader.list<PolicyRow>(
    "subscription_events",
    { org_id: orgId, event_type: "plan_version_pinned" },
    { orderBy: "created_at", ascending: false, limit: 5 },
  );
  const pinned = pinnedEvents.find((row) => {
    const meta = toJsonObject(row.metadata);
    return row.to_plan === planKey && typeof meta.plan_version === "number";
  });
  if (pinned) {
    const version = Number(toJsonObject(pinned.metadata).plan_version);
    const exact = await reader.getOne<PolicyRow>("plan_versions", { plan_key: planKey, version });
    if (exact) return exact;
  }
  const versions = await reader.list<PolicyRow>("plan_versions", { plan_key: planKey, active: true }, { orderBy: "version", ascending: false, limit: 1 });
  return versions[0] ?? null;
}

async function requiredPlans(reader: PolicyReader, featureKey: string): Promise<string[]> {
  const policies = await reader.list<PolicyRow>("feature_plan_policies", { feature_key: featureKey });
  const found = new Set<string>();
  for (const row of policies) {
    if (row.plan_key && asBool(row.enabled, true)) found.add(String(row.plan_key));
  }
  if (found.size === 0) {
    const versions = await reader.list<PolicyRow>("plan_versions", { active: true });
    for (const row of versions) {
      const features = toJsonObject(row.features);
      if (features[featureKey] === true) found.add(String(row.plan_key));
    }
  }
  return ["free", "starter", "pro", "business", "enterprise"].filter((plan) => found.has(plan));
}

async function computeDecision(reader: PolicyReader, input: EvaluatePolicyInput, orgPlan: string): Promise<FeatureDecision> {
  const now = Date.now();
  const evaluatedAt = new Date(now).toISOString();
  const featureKey = input.featureKey;
  const definition = await reader.getOne<PolicyRow>("feature_definitions", { feature_key: featureKey });
  const base: FeatureDecision = {
    featureKey,
    registered: Boolean(definition && definition.active !== false),
    allowed: true,
    limit: null,
    used: null,
    remaining: null,
    source: "default",
    currentPlan: orgPlan,
    requiredPlans: [],
    reason: null,
    evaluatedAt,
  };
  if (!definition) {
    return {
      ...base,
      registered: false,
      allowed: false,
      reason: {
        code: "FEATURE_RESTRICTED",
        feature: featureKey,
        currentPlan: orgPlan,
        requiredPlans: [],
        upgradeUrl: upgradeUrl(featureKey),
        source: "default",
      },
    };
  }

  const required = await requiredPlans(reader, featureKey);
  const sim = input.simulatedOverrides;

  const finish = (allowed: boolean, source: PolicySource, limit: number | null): FeatureDecision => {
    const next: FeatureDecision = { ...base, allowed, source, limit };
    if (!allowed) {
      return {
        ...next,
        requiredPlans: required,
        reason: {
          code: "FEATURE_RESTRICTED",
          feature: featureKey,
          currentPlan: orgPlan,
          requiredPlans: required,
          upgradeUrl: upgradeUrl(featureKey),
          source,
        },
      };
    }
    return next;
  };
  const deny = (d: FeatureDecision, source: PolicySource, _message: string): FeatureDecision => ({
    ...d,
    allowed: false,
    source,
    requiredPlans: required,
    reason: {
      code: "FEATURE_RESTRICTED",
      feature: featureKey,
      currentPlan: orgPlan,
      requiredPlans: required,
      upgradeUrl: upgradeUrl(featureKey),
      source,
    },
  });

  if (definition.active === false) {
    // Inactive definitions behave like an emergency platform disable.
    return deny(base, "emergency_disable", "Feature is disabled at the platform level.");
  }

  // 1. Platform-wide emergency disable.
  const rollout = await reader.getOne<PolicyRow>("feature_rollouts", { feature_key: featureKey });
  if (sim?.platformDisabled === true || (sim?.platformDisabled === undefined && rollout && (rollout.status === "disabled" || rollout.status === "kill_switch"))) {
    return deny(base, "emergency_disable", "Emergency disabled.");
  }
  if (sim?.platformDisabled === undefined && rollout && rollout.status === "enabled") {
    const pctRaw = asNumber(rollout.rollout_pct ?? rollout.rollout_percentage ?? 100);
    const pct = pctRaw === null ? 100 : Math.max(0, Math.min(100, pctRaw));
    if (pct < 100 && deterministicRolloutBucket(input.orgId, featureKey) >= pct) {
      return deny(base, "emergency_disable", "Workspace is outside the current rollout percentage.");
    }
  }
  if (sim?.platformDisabled === undefined && definition.default_status === "disabled" && !rollout) {
    return deny(base, "emergency_disable", "Default disabled.");
  }

  // 2. Explicit admin restriction (revocation or negative workspace override).
  const revocations = await reader.list<PolicyRow>("entitlement_revocations", { org_id: input.orgId, feature_key: featureKey }, { orderBy: "created_at", ascending: false, limit: 100 });
  const revoked = revocations.find((row) => !row.user_id || (input.userId && row.user_id === input.userId));
  if (revoked) return deny(base, "admin_restriction", "Revoked by admin.");
  const wsOverrides = await reader.list<PolicyRow>(
    "feature_workspace_overrides",
    { org_id: input.orgId, feature_key: featureKey },
    { orderBy: "created_at", ascending: false, limit: 10 },
  );
  const activeWs = wsOverrides.find((row) => isActive(row, now));
  if (activeWs && sim?.workspaceEnabled === undefined && !asBool(activeWs.enabled, true)) {
    return deny(base, "admin_restriction", "Restricted for workspace.");
  }

  // 3. User-level override / grant.
  const userEnabled = sim?.userEnabled;
  if (userEnabled === false) return deny(base, "user_override", "Disabled for user.");
  if (userEnabled === true) return finish(true, "user_override", sim?.userLimit ?? null);
  if (input.userId) {
    const userOverrides = await reader.list<PolicyRow>(
      "feature_user_overrides",
      { org_id: input.orgId, user_id: input.userId, feature_key: featureKey },
      { orderBy: "created_at", ascending: false, limit: 10 },
    );
    const activeUser = userOverrides.find((row) => isActive(row, now));
    if (activeUser) {
      const enabled = asBool(activeUser.enabled, true);
      return finish(enabled, "user_override", asNumber(activeUser.limit_value));
    }
    const grants = await reader.list<PolicyRow>(
      "user_entitlement_grants",
      { org_id: input.orgId, user_id: input.userId, feature_key: featureKey, enabled: true },
      { orderBy: "created_at", ascending: false, limit: 10 },
    );
    const activeGrant = grants.find((row) => isActive(row, now));
    if (activeGrant) return finish(true, "user_override", asNumber(activeGrant.limit_value));
  }

  // 4. Workspace-level override.
  if (sim?.workspaceEnabled !== undefined) {
    return finish(sim.workspaceEnabled, "workspace_override", sim.workspaceLimit ?? null);
  }
  if (activeWs) return finish(asBool(activeWs.enabled, true), "workspace_override", asNumber(activeWs.limit_value));

  // 5. Plan-level policy.
  if (sim?.planEnabled !== undefined) return finish(sim.planEnabled, "plan_policy", sim.planLimit ?? null);
  const planPolicy = await reader.getOne<PolicyRow>("feature_plan_policies", { feature_key: featureKey, plan_key: orgPlan });
  if (planPolicy) {
    return finish(asBool(planPolicy.enabled, false), "plan_policy", asNumber(planPolicy.limit_value));
  }
  const planVersion = await resolvePlanVersion(reader, input.orgId, orgPlan);
  if (planVersion) {
    const features = toJsonObject(planVersion.features);
    const limits = toJsonObject(planVersion.limits);
    if (typeof features[featureKey] === "boolean") {
      const limit = asNumber(limits[featureKey]);
      return finish(features[featureKey] === true, "plan_policy", limit);
    }
  }

  // 6. Asset-level override.
  if (input.assetId) {
    if (sim?.assetEnabled !== undefined && sim.assetEnabled !== null) return finish(sim.assetEnabled, "asset_override", null);
    const assetOverride = await reader.getOne<PolicyRow>("feature_asset_overrides", { feature_key: featureKey, asset_id: input.assetId });
    if (assetOverride) {
      const planKeys = Array.isArray(assetOverride.plan_keys) ? (assetOverride.plan_keys as unknown[]).map(String) : [];
      const allowed = asBool(assetOverride.enabled, false) || planKeys.includes(orgPlan);
      return finish(allowed, "asset_override", null);
    }
  }

  // 7. Default.
  const defaultAllowed = asBool(definition.default_enabled, definition.default_status === "enabled");
  // Unknown features default to allowed for paid plans if the plan's version says so; fallback is definition default.
  return finish(defaultAllowed, "default", null);
}

async function withUsage(reader: PolicyReader, decision: FeatureDecision, orgId: string): Promise<FeatureDecision> {
  if (!decision.registered) return decision;
  let used: number | null = null;
  let limit = decision.limit;
  if ((FEATURE_KEYS as readonly string[]).includes(decision.featureKey)) {
    const entitlement = await reader.getOne<PolicyRow>("entitlements", { org_id: orgId, feature: decision.featureKey });
    if (entitlement) {
      used = asNumber(entitlement.used_value) ?? 0;
      if (limit === null) limit = asNumber(entitlement.limit_value);
    }
  } else {
    const quota = await reader.getOne<PolicyRow>("quota_allocations", { org_id: orgId, feature_key: decision.featureKey });
    if (quota) {
      used = asNumber(quota.used_value) ?? 0;
      if (limit === null) limit = asNumber(quota.limit_value);
    }
  }
  const remaining = limit === null ? null : limit < 0 ? null : Math.max(0, limit - (used ?? 0));
  return { ...decision, used, limit, remaining };
}

/**
 * Resolves the effective plan for an organization. An unexpired row in
 * subscription_overrides (additive Phase 17 table) takes precedence over the
 * Phase 3 orgs.plan value, which is constrained to free/pro/enterprise. This
 * lets extension plans (starter/business) be assigned without mutating Phase 3
 * tables or constraints.
 */
export async function resolveEffectivePlan(reader: PolicyReader, orgId: string): Promise<{ orgPlan: string; effectivePlan: string; override: PolicyRow | null }> {
  const org = await reader.requireOrg(orgId);
  const orgPlan = String(org.plan);
  const overrides = await reader.list<PolicyRow>("subscription_overrides", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 20 });
  const now = Date.now();
  const active = overrides.find((row) => {
    const expires = typeof row.expires_at === "string" ? Date.parse(row.expires_at) : null;
    return row.plan_key && (expires === null || Number.isNaN(expires) || expires > now);
  });
  return { orgPlan, effectivePlan: active ? String(active.plan_key) : orgPlan, override: active ?? null };
}

export async function evaluateFeaturePolicy(reader: PolicyReader, input: EvaluatePolicyInput): Promise<FeatureDecision> {
  const { effectivePlan } = await resolveEffectivePlan(reader, input.orgId);
  const cacheKey = [input.orgId, input.userId ?? "-", input.featureKey, input.operation ?? "-", input.assetId ?? "-", effectivePlan, input.simulatedOverrides ? "sim" : "live"].join(":");
  if (!input.simulatedOverrides) {
    const cached = cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.value;
  }
  const decision = await withUsage(reader, await computeDecision(reader, input, effectivePlan), input.orgId);
  if (!input.simulatedOverrides) cache.set(cacheKey, { expires: Date.now() + CACHE_TTL_MS, value: decision });
  return decision;
}

export interface EffectiveEntitlementSummary {
  featureKey: string;
  name: string;
  module: string;
  category: string;
  allowed: boolean;
  limit: number | null;
  used: number | null;
  remaining: number | null;
  source: PolicySource;
  requiredPlans: string[];
}

/** resolveEffectiveEntitlements(orgId): all registered features with effective decisions. */
export async function resolveEffectiveEntitlements(
  reader: PolicyReader,
  orgId: string,
  userId?: string | null,
): Promise<EffectiveEntitlementSummary[]> {
  const definitions = await reader.list<PolicyRow>("feature_definitions", { active: true }, { orderBy: "name", ascending: true });
  const out: EffectiveEntitlementSummary[] = [];
  for (const definition of definitions) {
    const featureKey = String(definition.feature_key);
    const decision = await evaluateFeaturePolicy(reader, { orgId, ...(userId ? { userId } : {}), featureKey });
    out.push({
      featureKey,
      name: String(definition.name ?? FEATURE_LABELS[featureKey as FeatureKey] ?? featureKey),
      module: String(definition.module ?? "core"),
      category: String(definition.category ?? "general"),
      allowed: decision.allowed,
      limit: decision.limit,
      used: decision.used,
      remaining: decision.remaining,
      source: decision.source,
      requiredPlans: decision.requiredPlans,
    });
  }
  return out;
}

/** Delegation helper used by BaseStore.checkEntitlement (Phase 3). Returns null when the feature is not registered. */
export async function resolveRegisteredFeature(
  reader: PolicyReader,
  input: { orgId: string; featureKey: FeatureKey; amount?: number; userId?: string | null },
): Promise<FeatureDecision | null> {
  const decision = await evaluateFeaturePolicy(reader, {
    orgId: input.orgId,
    featureKey: input.featureKey,
    ...(input.userId ? { userId: input.userId } : {}),
  });
  if (!decision.registered) return null;
  return decision;
}

export function planDisplayName(plan: string): string {
  if (plan === "free" || plan === "pro" || plan === "enterprise") return getPlan(plan).name;
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}
