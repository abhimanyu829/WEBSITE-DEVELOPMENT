import { billingEmailVerifySchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { verifyOrgBillingEmail } from "@/features/billing/profile";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const { ip } = requestContext(request);
    await enforceRateLimit(`billing-email-verify:${auth.orgId}:${auth.userId}`, 10, 60_000, "Too many verification attempts. Wait a moment and try again.");
    await enforceRateLimit(`billing-email-verify-ip:${ip ?? "unknown"}`, 20, 60_000, "Too many verification attempts. Wait a moment and try again.");
    const input = await readJson(request, billingEmailVerifySchema);
    const result = await verifyOrgBillingEmail({ orgId: auth.orgId, userId: auth.userId, code: input.code });
    logEvent("info", "billing_profile.email_verified", { orgId: auth.orgId });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
