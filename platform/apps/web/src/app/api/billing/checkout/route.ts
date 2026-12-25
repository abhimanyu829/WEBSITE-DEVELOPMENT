import { checkoutRequestSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createCheckoutSession } from "@/lib/services/billing";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`billing:checkout:${auth.orgId}`, 20, 60_000);
    const input = await readJson(request, checkoutRequestSchema);
    const session = await createCheckoutSession({ auth, plan: input.plan, billingOption: input.billingOption, couponCode: input.couponCode });
    return jsonOk(session);
  } catch (error) {
    return handleApiError(error);
  }
}
