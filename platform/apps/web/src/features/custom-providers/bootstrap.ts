import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import { readEnv } from "@getlayers/shared/env";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { ensureExtensionSeed } from "@/features/bootstrap";

export const CUSTOM_PROVIDER_FEATURE_KEY = "studio.model.custom_provider";

export const CUSTOM_PROVIDER_FEATURE_SEEDS: Array<{ plan: string; enabled: boolean; limit: number | null }> = [
  { plan: "free", enabled: false, limit: 0 },
  { plan: "starter", enabled: false, limit: 0 },
  { plan: "pro", enabled: true, limit: null },
  { plan: "business", enabled: true, limit: null },
  { plan: "plus", enabled: true, limit: null },
  { plan: "enterprise", enabled: true, limit: null },
];

export const CUSTOM_PROVIDER_ENV_VARS = [
  "GROQ_API_KEY",
  "TOGETHER_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "FIREWORKS_API_KEY",
  "PERPLEXITY_API_KEY",
  "CEREBRAS_API_KEY",
  "OLLAMA_BASE_URL",
  "OLLAMA_API_KEY",
] as const;

let seedPromise: Promise<void> | null = null;
let seedKey: string | null = null;

export function resetCustomProviderSeedCacheForTests(): void {
  seedPromise = null;
  seedKey = null;
}

/** Idempotent LocalStore/Supabase seed cache for the additive custom-provider feature key. */
export async function ensureCustomProviderSeeds(): Promise<void> {
  const key = `${readEnv("LOCAL_DATA_FILE") ?? "default"}:${readEnv("SUPABASE_URL") ? "supabase" : "local"}`;
  if (seedPromise && seedKey === key) return seedPromise;
  seedKey = key;
  const run = seedCustomProviderFeature();
  seedPromise = run.catch((error) => {
    seedPromise = null;
    seedKey = null;
    throw error;
  });
  return seedPromise;
}

async function seedCustomProviderFeature(): Promise<void> {
  await ensureExtensionSeed();
  await ensureAgentSeed();
  const store = getStore();
  const existingDefinition = await store.getOne<Record<string, unknown>>("feature_definitions", { feature_key: CUSTOM_PROVIDER_FEATURE_KEY });
  if (!existingDefinition) {
    await store.insertRow("feature_definitions", {
      feature_key: CUSTOM_PROVIDER_FEATURE_KEY,
      name: "Custom model providers",
      description: "Allow workspaces on permitted plans to use admin-configured OpenAI-compatible custom model providers.",
      module: "studio",
      category: "model",
      default_enabled: false,
      default_status: "enabled",
      active: true,
      version: 1,
      config: { requiredPlan: "pro" },
    });
  }
  for (const seed of CUSTOM_PROVIDER_FEATURE_SEEDS) {
    const existing = await store.getOne<Record<string, unknown>>("feature_plan_policies", { feature_key: CUSTOM_PROVIDER_FEATURE_KEY, plan_key: seed.plan });
    if (!existing) {
      await store.insertRow("feature_plan_policies", {
        feature_key: CUSTOM_PROVIDER_FEATURE_KEY,
        plan_key: seed.plan,
        enabled: seed.enabled,
        limit_value: seed.limit,
        config: {},
      });
    }
  }
  invalidateFeaturePolicyCache();
}
