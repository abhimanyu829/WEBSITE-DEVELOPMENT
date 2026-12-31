import { billingPhoneSendSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readBodyText } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requestBillingPhoneVerification } from "@/features/billing/profile";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const { ip } = requestContext(request);
    await enforceRateLimit(`billing-phone-send:${auth.orgId}:${auth.userId}`, 5, 60_000, "Too many OTP requests. Wait a moment and try again.");
    await enforceRateLimit(`billing-phone-send-ip:${ip ?? "unknown"}`, 10, 60_000, "Too many OTP requests. Wait a moment and try again.");
    const rawText = await readBodyText(request, 20_000);
    let body: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        body = JSON.parse(rawText);
      } catch {
        return Response.json({ error: { code: "VALIDATION_ERROR", message: "Request body must be valid JSON." } }, { status: 400 });
      }
    }
    const parsed = billingPhoneSendSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid phone number." } }, { status: 400 });
    }
    const result = await requestBillingPhoneVerification({
      orgId: auth.orgId,
      userId: auth.userId,
      ...(parsed.data.phone ? { phone: parsed.data.phone } : {}),
    });
    logEvent("info", "billing_profile.phone_otp_sent", { orgId: auth.orgId, delivered: result.delivered });
    return jsonOk({
      verificationId: result.verificationId,
      expiresAt: result.expiresAt,
      phoneChanged: result.phoneChanged,
      delivered: result.delivered,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

