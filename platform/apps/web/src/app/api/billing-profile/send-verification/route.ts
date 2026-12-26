import { billingEmailSendSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readBodyText } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { requestBillingEmailVerification } from "@/features/billing/profile";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    const rawText = await readBodyText(request, 20_000);
    let body: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        body = JSON.parse(rawText);
      } catch {
        return Response.json({ error: { code: "VALIDATION_ERROR", message: "Request body must be valid JSON." } }, { status: 400 });
      }
    }
    const parsed = billingEmailSendSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request." } }, { status: 400 });
    }
    const email = (parsed.data as { email?: string }).email;
    const result = await requestBillingEmailVerification({
      orgId: auth.orgId,
      userId: auth.userId,
      ...(email ? { email } : {}),
    });
    // Never return the plain code in the HTTP response; only delivery metadata.
    logEvent("info", "billing_profile.verification_sent", {
      requestId,
      orgId: auth.orgId,
      emailChanged: result.emailChanged,
      delivered: result.delivered,
    });
    return jsonOk({ verificationId: result.verificationId, expiresAt: result.expiresAt, emailChanged: result.emailChanged, delivered: result.delivered });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
