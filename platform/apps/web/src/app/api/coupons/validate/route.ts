import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { evaluateCoupon } from "@/features/coupons/coupons";

export const dynamic = "force-dynamic";

const schema = z.object({
  code: z.string().trim().min(2).max(64),
  planId: z.string().trim().min(1).max(64).optional(),
  amountInr: z.number().min(0).max(10_000_000).optional(),
  firstPurchase: z.boolean().optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`coupons:validate:${auth.orgId}`, 30, 60_000);
    const input = await readJson(request, schema);
    const evaluation = await evaluateCoupon({
      orgId: auth.orgId,
      userId: auth.userId,
      code: input.code,
      ...(input.planId !== undefined ? { planId: input.planId } : {}),
      ...(input.amountInr !== undefined ? { amountInr: input.amountInr } : {}),
      ...(input.firstPurchase !== undefined ? { firstPurchase: input.firstPurchase } : {}),
    });
    return jsonOk({
      eligible: evaluation.eligible,
      reasonCode: evaluation.reasonCode,
      reason: evaluation.reason,
      discountAmount: evaluation.discountAmount,
      benefit: evaluation.benefit,
      coupon: evaluation.eligible
        ? {
            id: evaluation.coupon.id,
            code: evaluation.coupon.code,
            type: evaluation.coupon.type,
            value: evaluation.coupon.value,
            description: typeof evaluation.coupon.metadata?.description === "string" ? evaluation.coupon.metadata.description : null,
          }
        : null,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
