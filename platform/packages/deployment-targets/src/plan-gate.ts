import { AppError } from "@getlayers/shared";
import type { DeploymentTargetKey } from "./checklist";
import { TARGET_FEATURE_KEYS } from "./checklist";

export const DEPLOYMENT_TARGET_FEATURE_KEYS = [
  "deployment.target.remote_vm",
  "deployment.target.self_hosted",
  "deployment.custom_domain",
] as const;

export type DeploymentTargetFeatureKey = (typeof DEPLOYMENT_TARGET_FEATURE_KEYS)[number];

export const REQUIRED_PLAN_FOR_FEATURE: Record<DeploymentTargetFeatureKey, string> = {
  "deployment.target.remote_vm": "pro",
  "deployment.target.self_hosted": "free",
  "deployment.custom_domain": "starter",
};

export const DEFAULT_PLAN_TARGETS: Record<string, DeploymentTargetKey[]> = {
  free: ["self_hosted"],
  starter: ["self_hosted"],
  pro: ["remote_vm", "self_hosted"],
  business: ["remote_vm", "self_hosted"],
  enterprise: ["remote_vm", "self_hosted"],
};

export interface PlanGateFeatureResult {
  allowed: boolean;
  featureKey?: string;
  reason?: string | null | undefined;
  requiredPlans?: string[] | undefined;
  upgradePath?: string;
}

export type FeatureGateLookup = (featureKey: DeploymentTargetFeatureKey) => PlanGateFeatureResult;

export function defaultFeatureLookup(plan: string): FeatureGateLookup {
  return (featureKey) => {
    const required = REQUIRED_PLAN_FOR_FEATURE[featureKey];
    if (featureKey === "deployment.custom_domain") {
      return { allowed: plan === "starter" || plan === "pro" || plan === "business" || plan === "enterprise", featureKey, requiredPlans: [required] };
    }
    const allowedTargets = DEFAULT_PLAN_TARGETS[plan] ?? DEFAULT_PLAN_TARGETS.free ?? ["self_hosted"];
    const target: DeploymentTargetKey = featureKey === "deployment.target.remote_vm" ? "remote_vm" : "self_hosted";
    return { allowed: allowedTargets.includes(target), featureKey, requiredPlans: [required] };
  };
}

export interface TargetGateInput {
  plan: string;
  ticked: DeploymentTargetKey[];
  featureLookup: FeatureGateLookup;
  allowedPlansByTarget?: Partial<Record<DeploymentTargetKey, string[]>>;
}

export interface TargetGateResult {
  allowedTargets: DeploymentTargetKey[];
  deniedTargets: Array<{
    targetKey: DeploymentTargetKey;
    featureKey: DeploymentTargetFeatureKey;
    code: "FEATURE_RESTRICTED";
    currentPlan: string;
    requiredPlans: string[];
    upgradePath: string;
    reason: string;
  }>;
}

export function featureUpgradePath(featureKey: string): string {
  return `/pricing?feature=${encodeURIComponent(featureKey)}`;
}

/** Second routing filter (after admin checklist): plan + feature policy + allowed_plans. */
export function evaluateTargetPlanGate(input: TargetGateInput): TargetGateResult {
  const allowedTargets: DeploymentTargetKey[] = [];
  const deniedTargets: TargetGateResult["deniedTargets"] = [];
  for (const targetKey of input.ticked) {
    const featureKey: DeploymentTargetFeatureKey = TARGET_FEATURE_KEYS[targetKey] as DeploymentTargetFeatureKey;
    const configPlans = input.allowedPlansByTarget?.[targetKey] ?? [];
    const configAllows = configPlans.length === 0 || configPlans.includes(input.plan);
    const decision = input.featureLookup(featureKey);
    if (decision.allowed && configAllows) {
      allowedTargets.push(targetKey);
      continue;
    }
    const requiredPlan = REQUIRED_PLAN_FOR_FEATURE[featureKey];
    const requiredPlans = decision.requiredPlans && decision.requiredPlans.length > 0 ? decision.requiredPlans : [requiredPlan];
    deniedTargets.push({
      targetKey,
      featureKey,
      code: "FEATURE_RESTRICTED",
      currentPlan: input.plan,
      requiredPlans,
      upgradePath: decision.upgradePath ?? featureUpgradePath(featureKey),
      reason: configAllows
        ? decision.reason ?? `${featureKey} is not available on the current plan.`
        : `${targetKey} target is not allowed for plan ${input.plan}.`,
    });
  }
  return { allowedTargets, deniedTargets };
}

export function restrictedError(denial: { featureKey: string; currentPlan: string; requiredPlans: string[]; upgradePath: string; reason: string }): AppError {
  return new AppError(
    "FEATURE_RESTRICTED",
    denial.reason,
    403,
    {
      code: "FEATURE_RESTRICTED",
      featureKey: denial.featureKey,
      currentPlan: denial.currentPlan,
      requiredPlans: denial.requiredPlans,
      upgradePath: denial.upgradePath,
    },
  );
}

export function assertTargetFeatureAllowed(input: { featureKey: DeploymentTargetFeatureKey; plan: string; featureLookup: FeatureGateLookup }): void {
  const decision = input.featureLookup(input.featureKey);
  if (decision.allowed) return;
  throw restrictedError({
    featureKey: input.featureKey,
    currentPlan: input.plan,
    requiredPlans: decision.requiredPlans && decision.requiredPlans.length > 0 ? decision.requiredPlans : [REQUIRED_PLAN_FOR_FEATURE[input.featureKey]],
    upgradePath: decision.upgradePath ?? featureUpgradePath(input.featureKey),
    reason: decision.reason ?? `${input.featureKey} is not available on your current plan.`,
  });
}

export function assertCustomDomainAllowed(input: { plan: string; allowed: boolean; requiredPlans?: string[]; reason?: string }): void {
  if (input.allowed) return;
  throw restrictedError({
    featureKey: "deployment.custom_domain",
    currentPlan: input.plan,
    requiredPlans: input.requiredPlans && input.requiredPlans.length > 0 ? input.requiredPlans : ["starter"],
    upgradePath: featureUpgradePath("deployment.custom_domain"),
    reason: input.reason ?? "Custom domains are available on paid plans. Upgrade to add your own domain, or keep your free subdomain.",
  });
}
