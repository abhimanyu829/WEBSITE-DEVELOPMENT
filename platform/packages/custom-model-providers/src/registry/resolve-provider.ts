import { evaluateFeaturePolicy, getStore, resolveEffectivePlan, type BaseStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { OpenAICompatibleAdapter } from "../adapters/openai-compatible";
import { parseCustomModelIdentifier, resolveProvider } from "./list-providers";
import { checkCustomProviderPlanPolicy } from "./plan-policy";
import type { CustomProviderConfig, CustomProviderRuntimeDeps, ResolvedModelEndpoint } from "../types";

export const CUSTOM_PROVIDER_FEATURE_KEY = "studio.model.custom_provider";

export interface ResolveModelEndpointDeps extends CustomProviderRuntimeDeps {
  store?: BaseStore;
  hydrateConfig?: (config: CustomProviderConfig) => CustomProviderConfig;
}

/**
 * Additive resolver used before Phase 6's gateway call. Returns null when the
 * model id is not a custom-provider model (caller falls through to the frozen
 * Phase 6 gateway unchanged). When allowed, returns the OpenAI-compatible
 * adapter; plan/feature denials throw structured FEATURE_RESTRICTED.
 */
export async function resolveModelEndpoint(modelId: string, orgId: string, deps: ResolveModelEndpointDeps = {}): Promise<ResolvedModelEndpoint | null> {
  const parsed = parseCustomModelIdentifier(modelId);
  if (!parsed) return null;
  const store = deps.store ?? getStore();
  const config = await resolveProvider(parsed.providerKey, store);
  if (!config) return null;
  if (config.provider_type !== "openai_compatible") return null;
  if (config.is_enabled !== true) return null;
  if (config.health_status === "down") return null;

  const org = await store.requireOrg(orgId);
  const effective = await resolveEffectivePlan(store, orgId);
  const currentPlan = effective.effectivePlan || org.plan;

  const feature = await evaluateFeaturePolicy(store, { orgId, featureKey: CUSTOM_PROVIDER_FEATURE_KEY });
  if (feature.registered && !feature.allowed) {
    throw new AppError(
      "FEATURE_RESTRICTED",
      feature.reason?.code === "FEATURE_RESTRICTED"
        ? `${CUSTOM_PROVIDER_FEATURE_KEY} is not available on your current plan. Upgrade to use custom model providers.`
        : "Custom model providers are restricted for this workspace.",
      403,
      feature.reason ?? {
        code: "FEATURE_RESTRICTED",
        feature: CUSTOM_PROVIDER_FEATURE_KEY,
        featureKey: CUSTOM_PROVIDER_FEATURE_KEY,
        providerKey: parsed.providerKey,
        currentPlan,
        requiredPlans: feature.requiredPlans,
        upgradeUrl: `/pricing?feature=${encodeURIComponent(CUSTOM_PROVIDER_FEATURE_KEY)}`,
        source: feature.source,
      },
    );
  }

  const policy = await checkCustomProviderPlanPolicy({
    providerKey: parsed.providerKey,
    plan: currentPlan,
    modelId: parsed.modelId,
    store,
  });
  if (!policy.allowed) {
    const message =
      policy.reason === "MODEL_NOT_ALLOWED"
        ? `The model ${parsed.modelId} is not allowed for provider ${parsed.providerKey} on the ${currentPlan} plan.`
        : policy.reason === "TOKEN_LIMIT_EXCEEDED"
          ? `The requested token limit exceeds the ${currentPlan} plan limit for ${parsed.providerKey}.`
          : `Custom provider ${parsed.providerKey} is not allowed on the ${currentPlan} plan.`;
    throw new AppError("FEATURE_RESTRICTED", message, 403, {
      code: "FEATURE_RESTRICTED",
      reason: policy.reason,
      feature: CUSTOM_PROVIDER_FEATURE_KEY,
      featureKey: CUSTOM_PROVIDER_FEATURE_KEY,
      providerKey: parsed.providerKey,
      modelId: parsed.modelId,
      currentPlan,
      requiredPlans: policy.requiredPlans.length > 0 ? policy.requiredPlans : ["pro", "plus", "enterprise"],
      upgradeUrl: `/pricing?feature=${encodeURIComponent(CUSTOM_PROVIDER_FEATURE_KEY)}`,
    });
  }
  if (!policy.policy) return null;

  const hydratedConfig = deps.hydrateConfig ? deps.hydrateConfig(config) : config;
  const adapter = new OpenAICompatibleAdapter(hydratedConfig, {
    ...(deps.envLookup ? { envLookup: deps.envLookup } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  return {
    adapter,
    providerKey: parsed.providerKey,
    modelId: parsed.modelId,
    config,
    planPolicy: policy.policy,
  };
}
