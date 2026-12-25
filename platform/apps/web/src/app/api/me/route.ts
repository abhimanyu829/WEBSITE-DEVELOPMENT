import { getStore } from "@getlayers/db";
import { getAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await getAuthContext();
    const store = getStore();
    const [org, entitlements, models, flags] = await Promise.all([
      store.requireOrg(auth.orgId),
      store.getEntitlements(auth.orgId),
      store.availableModelsForPlan(auth.plan),
      store.listFeatureFlags(),
    ]);
    return jsonOk({
      user: { id: auth.userId, email: auth.email, displayName: auth.displayName, role: auth.role, isPlatformAdmin: auth.isPlatformAdmin, isDemo: auth.isDemo },
      org: { id: org.id, name: org.name, slug: org.slug, plan: org.plan, planStatus: org.plan_status, periodEnd: org.plan_current_period_end },
      entitlements,
      models: models.map((m) => ({ id: m.id, displayName: m.display_name, provider: m.provider, modelId: m.model_id, description: m.description, maxTokens: m.max_tokens_per_run, isDefault: m.is_default })),
      featureFlags: Object.fromEntries(flags.map((f) => [f.key, f.enabled])),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
