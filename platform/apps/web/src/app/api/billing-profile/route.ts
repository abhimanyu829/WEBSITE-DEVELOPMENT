import { billingProfileInputSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readBodyText } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { BILLING_PROFILE_REDIRECT } from "@/features/billing/gate";
import { getBillingProfileForOrg, normalizeBillingProfilePayload, saveOrgBillingProfile } from "@/features/billing/profile";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const status = await getBillingProfileForOrg(auth.orgId);
    return jsonOk({
      profile: status.profile,
      complete: status.complete,
      verified: status.verified,
      phoneVerified: status.phoneVerified,
      missingFields: status.missingFields,
      redirectTo: BILLING_PROFILE_REDIRECT,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

async function upsert(request: Request): Promise<Response> {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    const rawText = await readBodyText(request, 100_000);
    let parsedRaw: unknown;
    try {
      parsedRaw = rawText ? JSON.parse(rawText) : {};
    } catch {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "Request body must be valid JSON." } }, { status: 400 });
    }
    const normalized = normalizeBillingProfilePayload((parsedRaw ?? {}) as Record<string, unknown>);
    const parsed = billingProfileInputSchema.safeParse(normalized);
    if (!parsed.success) {
      return Response.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: parsed.error.issues[0]?.message ?? "Billing profile validation failed.",
            details: parsed.error.issues.slice(0, 5).map((issue) => ({ path: issue.path.join("."), message: issue.message })),
          },
        },
        { status: 400 },
      );
    }
    const saved = await saveOrgBillingProfile({ orgId: auth.orgId, userId: auth.userId, payload: parsed.data as unknown as Record<string, unknown> });
    logEvent("info", "billing_profile.saved", { requestId, orgId: auth.orgId, emailChanged: saved.emailChanged, phoneChanged: saved.phoneChanged, verified: saved.profile.verified, phoneVerified: saved.profile.phoneVerified });
    return jsonOk({
      profile: saved.profile.profile,
      complete: saved.profile.complete,
      verified: saved.profile.verified,
      phoneVerified: saved.profile.phoneVerified,
      missingFields: saved.profile.missingFields,
      redirectTo: BILLING_PROFILE_REDIRECT,
      emailChanged: saved.emailChanged,
      phoneChanged: saved.phoneChanged,
      resetVerification: saved.resetVerification,
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export const PUT = upsert;
export const PATCH = upsert;
export const POST = upsert;
