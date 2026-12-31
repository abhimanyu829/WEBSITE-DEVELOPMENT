import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { setPlanFeaturePolicy } from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.object({
  featureKey: z.string().trim().min(1).max(80),
  planKey: z.string().trim().min(1).max(40),
  enabled: z.boolean(),
  limitValue: z.number().int().min(0).max(1_000_000).nullable(),
  reason: z.string().trim().min(4).max(300),
});

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const policy = await setPlanFeaturePolicy({
      actorUserId: auth.userId,
      featureKey: input.featureKey,
      planKey: input.planKey,
      enabled: input.enabled,
      limitValue: input.limitValue,
      reason: input.reason,
    });
    return jsonOk({ policy });
  } catch (error) {
    return handleApiError(error);
  }
}
