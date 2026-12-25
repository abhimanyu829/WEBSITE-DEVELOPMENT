import { getStore, type BaseStore } from "@getlayers/db";
import type { CustomProviderPlanPolicy } from "../types";

export const CUSTOM_PROVIDER_PLAN_KEYS = ["free", "starter", "pro", "plus", "enterprise"] as const;
export type CustomProviderPlanKey = (typeof CUSTOM_PROVIDER_PLAN_KEYS)[number];

const PLAN_ALIASES: Record<string, string[]> = {
  business: ["business", "plus"],
  plus: ["plus", "business"],
};

export function normalizePlanKey(plan: string): string {
  const normalized = String(plan ?? "").trim().toLowerCase();
  return normalized === "business" ? "plus" : normalized;
}

export async function listPlanPolicies(providerKey: string, store: BaseStore = getStore()): Promise<CustomProviderPlanPolicy[]> {
  return store.list<CustomProviderPlanPolicy>(
    "custom_provider_plan_policies",
    { provider_key: providerKey },
    { orderBy: "plan_key", ascending: true, limit: 50 },
  );
}

export function findPlanPolicy(policies: CustomProviderPlanPolicy[], plan: string): CustomProviderPlanPolicy | null {
  const normalized = String(plan ?? "").trim().toLowerCase();
  const candidates = PLAN_ALIASES[normalized] ?? [normalized];
  for (const candidate of candidates) {
    const row = policies.find((policy) => String(policy.plan_key).toLowerCase() === candidate);
    if (row) return row;
  }
  if (normalized === "plus" || normalized === "business") {
    return policies.find((policy) => {
      const key = String(policy.plan_key).toLowerCase();
      return key === "pro" && policies.every((p) => String(p.plan_key).toLowerCase() !== "plus" && String(p.plan_key).toLowerCase() !== "business");
    }) ?? null;
  }
  return null;
}

export function requiredPlansForProvider(policies: CustomProviderPlanPolicy[]): string[] {
  const ordered = ["free", "starter", "pro", "plus", "enterprise"];
  const allowed = policies.filter((policy) => policy.is_allowed === true).map((policy) => normalizePlanKey(policy.plan_key));
  return ordered.filter((plan) => allowed.includes(plan));
}

export interface PlanPolicyCheckInput {
  providerKey: string;
  plan: string;
  modelId: string;
  maxTokens?: number | null;
  store?: BaseStore;
}

export interface PlanPolicyCheckResult {
  allowed: boolean;
  policy: CustomProviderPlanPolicy | null;
  requiredPlans: string[];
  reason: "PLAN_NOT_ALLOWED" | "MODEL_NOT_ALLOWED" | "TOKEN_LIMIT_EXCEEDED" | null;
}

export async function checkCustomProviderPlanPolicy(input: PlanPolicyCheckInput): Promise<PlanPolicyCheckResult> {
  const store = input.store ?? getStore();
  const policies = await listPlanPolicies(input.providerKey, store);
  const requiredPlans = requiredPlansForProvider(policies);
  const policy = findPlanPolicy(policies, input.plan);
  if (!policy || policy.is_allowed !== true) {
    return { allowed: false, policy, requiredPlans, reason: "PLAN_NOT_ALLOWED" };
  }
  const allowedModels = Array.isArray(policy.allowed_model_ids) ? policy.allowed_model_ids.map(String) : [];
  if (allowedModels.length > 0 && !allowedModels.includes(input.modelId)) {
    return { allowed: false, policy, requiredPlans, reason: "MODEL_NOT_ALLOWED" };
  }
  const maxTokens = policy.max_tokens_per_request;
  if (maxTokens !== null && maxTokens !== undefined && Number(maxTokens) > 0 && input.maxTokens !== null && input.maxTokens !== undefined && input.maxTokens > Number(maxTokens)) {
    return { allowed: false, policy, requiredPlans, reason: "TOKEN_LIMIT_EXCEEDED" };
  }
  return { allowed: true, policy, requiredPlans, reason: null };
}
