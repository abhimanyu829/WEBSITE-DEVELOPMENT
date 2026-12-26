import { checkoutVerifySchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { completeCheckout } from "@/lib/services/billing";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`billing-verify:${auth.orgId}:${auth.userId}`, 20, 60_000, "Too many payment verification attempts. Wait a moment and try again.");
    const input = await readJson(request, checkoutVerifySchema);
    const org = await completeCheckout({
      auth,
      plan: input.plan,
      billingOption: input.billingOption,
      orderId: input.razorpay_order_id,
      subscriptionId: input.razorpay_subscription_id,
      paymentId: input.razorpay_payment_id,
      signature: input.razorpay_signature,
      couponCode: input.couponCode,
    });
    return jsonOk({ org, plan: org.plan, plan_status: org.plan_status });
  } catch (error) {
    return handleApiError(error);
  }
}
