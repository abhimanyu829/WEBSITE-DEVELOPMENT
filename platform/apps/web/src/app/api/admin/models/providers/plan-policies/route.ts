import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listCustomProvidersAdmin, updateCustomProviderPlanPolicies } from "@/features/custom-providers/admin";
import { listPlanPolicies } from "@getlayers/custom-model-providers";
import { notifyGate2ConfigInvalidate } from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  providerKey: z.string().trim().min(2).max(50),
  reason: z.string().trim().min(4).max(300),
  policies: z
    .array(
      z.object({
        planKey: z.enum(["free", "starter", "pro", "plus", "business", "enterprise"]),
        isAllowed: z.boolean(),
        maxRequestsPerMonth: z.number().int().min(0).max(100_000_000).nullable().optional(),
        maxTokensPerRequest: z.number().int().min(1).max(10_000_000).nullable().optional(),
        allowedModelIds: z.array(z.string().trim().min(1).max(160)).max(200).optional(),
      }),
    )
    .min(1)
    .max(10),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("model.provider.manage");
    const data = await listCustomProvidersAdmin();
    const providerRows = data.providers as Array<Record<string, unknown>>;
    const policiesByProvider: Record<string, unknown[]> = {};
    for (const provider of providerRows) {
      const key = String(provider.providerKey ?? provider.provider_key ?? "");
      if (!key) continue;
      policiesByProvider[key] = await listPlanPolicies(key);
    }
    return jsonOk({ providers: providerRows, policiesByProvider });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireSecurityPermission("model.provider.manage");
    const input = await readJson(request, schema);
    const result = await updateCustomProviderPlanPolicies({
      actorUserId: auth.userId,
      providerKey: input.providerKey,
      policies: input.policies,
      reason: input.reason,
    });
    notifyGate2ConfigInvalidate("custom_provider.plan_policies.updated");
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
