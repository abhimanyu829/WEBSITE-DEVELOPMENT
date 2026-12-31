import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { PLAN_IDS, type FeatureKey, type PlanId } from "@getlayers/shared";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({
  plan: z.enum(PLAN_IDS),
  reason: z.string().trim().min(4).max(300),
  expiresAt: z.string().datetime().nullable().optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireElevatedAdmin();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const store = getStore();
    const { org, override } = await store.applyPlanOverride({
      orgId: id,
      plan: input.plan as PlanId,
      expiresAt: input.expiresAt ?? null,
      reason: input.reason,
      createdBy: auth.userId,
    });
    return jsonOk({ org, override });
  } catch (error) {
    return handleApiError(error);
  }
}
