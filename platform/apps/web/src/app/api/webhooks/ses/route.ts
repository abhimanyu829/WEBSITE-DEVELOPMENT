import { AppError } from "@getlayers/shared";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { ensureEmailSeed } from "@getlayers/email-core";
import { parseSesEvents, processNormalizedProviderEvents, verifySesWebhook } from "@/features/email/webhooks";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await enforceRateLimit("webhook:email:ses", 240, 60_000);
    const rawBody = await request.text();
    if (rawBody.length > 1_000_000) throw new AppError("VALIDATION_ERROR", "Webhook body is too large.", 413);
    if (!(await verifySesWebhook(rawBody, request.headers))) throw new AppError("INVALID_SIGNATURE", "Invalid SES/SNS webhook signature.", 401);
    await ensureEmailSeed();
    const events = parseSesEvents(rawBody);
    if (events.length === 0) return jsonOk({ received: true, ignored: true, processed: 0, duplicates: 0, unmatched: 0 });
    const result = await processNormalizedProviderEvents("ses", events);
    return jsonOk({ received: true, processed: result.processed, duplicates: result.duplicates, unmatched: result.unmatched });
  } catch (error) {
    return handleApiError(error);
  }
}
