import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { ensureEmailSeed } from "@getlayers/email-core";
import { parseResendEvents, processNormalizedProviderEvents, verifyResendSignature } from "@/features/email/webhooks";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await enforceRateLimit("webhook:email:resend", 240, 60_000);
    if (!readEnv("RESEND_WEBHOOK_SECRET")) throw new AppError("SERVICE_UNAVAILABLE", "Resend webhook secret is not configured.", 503);
    const rawBody = await request.text();
    if (rawBody.length > 1_000_000) throw new AppError("VALIDATION_ERROR", "Webhook body is too large.", 413);
    if (!verifyResendSignature(rawBody, request.headers)) throw new AppError("INVALID_SIGNATURE", "Invalid Resend webhook signature.", 401);
    await ensureEmailSeed();
    const events = parseResendEvents(rawBody, request.headers);
    if (events.length === 0) return jsonOk({ received: true, ignored: true, processed: 0, duplicates: 0, unmatched: 0 });
    const result = await processNormalizedProviderEvents("resend", events);
    return jsonOk({ received: true, ...result, results: undefined });
  } catch (error) {
    return handleApiError(error);
  }
}
