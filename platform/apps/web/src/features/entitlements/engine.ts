import {
  evaluateFeaturePolicy,
  getStore,
  invalidateFeaturePolicyCache,
  resolveEffectiveEntitlements as dbResolveEffectiveEntitlements,
  resolveRegisteredFeature,
  type EffectiveEntitlementSummary,
  type FeatureDecision,
} from "@getlayers/db";
import { AppError, type FeatureKey } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export interface CheckFeatureOptions {
  orgId: string;
  featureKey: string;
  userId?: string | null;
  operation?: string | null;
  assetId?: string | null;
  amount?: number;
}

/**
 * The single enforcement helper for Phase 17 feature controls. Used by API
 * routes, server components and the simulator so all three produce the exact
 * same decision.
 */
export async function checkFeature(input: CheckFeatureOptions): Promise<FeatureDecision> {
  await ensureExtensionSeed();
  await ensureAgentSeed();
  const decision = await evaluateFeaturePolicy(getStore(), {
    orgId: input.orgId,
    featureKey: input.featureKey,
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.operation ? { operation: input.operation } : {}),
    ...(input.assetId ? { assetId: input.assetId } : {}),
  });
  if (!decision.allowed) {
    const reason = decision.reason;
    throw new AppError(
      "FEATURE_RESTRICTED",
      reason?.requiredPlans.length
        ? `${input.featureKey} is not available on your current plan. Upgrade to ${reason.requiredPlans.join(", ")} to unlock it.`
        : `${input.featureKey} is currently restricted for this workspace.`,
      403,
      reason ?? { feature: input.featureKey, currentPlan: decision.currentPlan, requiredPlans: decision.requiredPlans, upgradeUrl: `/pricing?feature=${input.featureKey}`, source: decision.source },
    );
  }
  const requestedAmount = input.amount ?? 1;
  if (decision.limit !== null && decision.used !== null && decision.limit >= 0 && requestedAmount > 0 && decision.used + requestedAmount > decision.limit) {
    throw new AppError("FEATURE_RESTRICTED", `${input.featureKey} limit reached for the current plan.`, 403, {
      feature: input.featureKey,
      currentPlan: decision.currentPlan,
      limit: decision.limit,
      used: decision.used,
      requested: requestedAmount,
      upgradeUrl: `/pricing?feature=${input.featureKey}`,
      source: decision.source,
    });
  }
  return decision;
}

export async function checkFeatureOrLegacy(orgId: string, featureKey: FeatureKey, amount = 1): Promise<{ source: "phase17" | "phase3" }> {
  await ensureExtensionSeed();
  const store = getStore();
  const decision = await resolveRegisteredFeature(store, { orgId, featureKey, amount });
  if (decision) {
    if (!decision.allowed) {
      const reason = decision.reason;
      throw new AppError("FEATURE_RESTRICTED", `${featureKey} is restricted on the current plan.`, 403, reason ?? { feature: featureKey, currentPlan: decision.currentPlan, requiredPlans: decision.requiredPlans, upgradeUrl: `/pricing?feature=${featureKey}`, source: decision.source });
    }
    return { source: "phase17" };
  }
  await store.checkEntitlement(orgId, featureKey, amount);
  return { source: "phase3" };
}

export async function getEffectiveEntitlements(orgId: string, userId?: string | null): Promise<EffectiveEntitlementSummary[]> {
  await ensureExtensionSeed();
  await ensureAgentSeed();
  return dbResolveEffectiveEntitlements(getStore(), orgId, userId ?? null);
}

export interface SimulationInput {
  orgId: string;
  featureKey: string;
  userId?: string | null;
  operation?: string | null;
  assetId?: string | null;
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

export interface SimulationResult {
  decision: FeatureDecision;
  denialReason: FeatureDecision["reason"];
  effectiveAccess: boolean;
  appliedEntitlement: { limit: number | null; used: number | null; remaining: number | null };
  overrideSource: string;
}

/** Runs the exact production evaluation function with optional simulated overrides. */
export async function runSimulation(input: SimulationInput): Promise<SimulationResult> {
  await ensureExtensionSeed();
  const decision = await evaluateFeaturePolicy(getStore(), {
    orgId: input.orgId,
    featureKey: input.featureKey,
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.operation ? { operation: input.operation } : {}),
    ...(input.assetId ? { assetId: input.assetId } : {}),
    ...(input.simulatedOverrides ? { simulatedOverrides: input.simulatedOverrides } : {}),
  });
  return {
    decision,
    denialReason: decision.reason,
    effectiveAccess: decision.allowed,
    appliedEntitlement: { limit: decision.limit, used: decision.used, remaining: decision.remaining },
    overrideSource: decision.source,
  };
}

export function invalidateEntitlementCache(): void {
  invalidateFeaturePolicyCache();
}

/** Maps Phase 3 feature keys to their dashboard nav/feature gate identifiers. */
export function featureAllowed(summaries: EffectiveEntitlementSummary[], featureKey: string): boolean {
  const found = summaries.find((s) => s.featureKey === featureKey);
  return found ? found.allowed : true;
}
