import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { ensureEmailSeed } from "@getlayers/email-core";
import { parseSendgridEvents, processNormalizedProviderEvents, verifySendgridSignature } from "@/features/email/webhooks";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await enforceRateLimit("webhook:email:sendgrid", 240, 60_000);
    if (!readEnv("SENDGRID_WEBHOOK_SECRET")) throw new AppError("SERVICE_UNAVAILABLE", "SendGrid webhook secret is not configured.", 503);
    const rawBody = await request.text();
    if (rawBody.length > 1_000_000) throw new AppError("VALIDATION_ERROR", "Webhook body is too large.", 413);
    if (!verifySendgridSignature(rawBody, request.headers)) throw new AppError("INVALID_SIGNATURE", "Invalid SendGrid webhook signature.", 401);
    await ensureEmailSeed();
    const events = parseSendgridEvents(rawBody);
    if (events.length === 0) return jsonOk({ received: true, ignored: true, processed: 0, duplicates: 0, unmatched: 0 });
    const result = await processNormalizedProviderEvents("sendgrid", events);
    return jsonOk({ received: true, processed: result.processed, duplicates: result.duplicates, unmatched: result.unmatched });
  } catch (error) {
    return handleApiError(error);
  }
}
