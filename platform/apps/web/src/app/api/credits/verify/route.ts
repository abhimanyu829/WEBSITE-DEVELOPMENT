import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { verifyCreditPackagePayment } from "@/lib/services/billing";

export const dynamic = "force-dynamic";

const schema = z.object({
  packageId: z.string().trim().min(1).max(120),
  razorpay_order_id: z.string().min(4),
  razorpay_payment_id: z.string().min(4),
  razorpay_signature: z.string().min(10),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`credits-verify:${auth.orgId}:${auth.userId}`, 20, 60_000, "Too many credit verification attempts. Wait a moment and try again.");
    const input = await readJson(request, schema);
    const result = await verifyCreditPackagePayment({
      auth,
      packageId: input.packageId,
      orderId: input.razorpay_order_id,
      paymentId: input.razorpay_payment_id,
      signature: input.razorpay_signature,
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
