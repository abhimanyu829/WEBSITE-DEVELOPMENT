import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { ensureEmailSeed } from "@getlayers/email-core";
import { parsePostmarkEvents, processNormalizedProviderEvents, verifyPostmarkSignature } from "@/features/email/webhooks";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await enforceRateLimit("webhook:email:postmark", 240, 60_000);
    if (!readEnv("POSTMARK_WEBHOOK_SECRET")) throw new AppError("SERVICE_UNAVAILABLE", "Postmark webhook secret is not configured.", 503);
    const rawBody = await request.text();
    if (rawBody.length > 1_000_000) throw new AppError("VALIDATION_ERROR", "Webhook body is too large.", 413);
    if (!verifyPostmarkSignature(request.headers, new URL(request.url))) throw new AppError("INVALID_SIGNATURE", "Invalid Postmark webhook secret.", 401);
    await ensureEmailSeed();
    const events = parsePostmarkEvents(rawBody);
    if (events.length === 0) return jsonOk({ received: true, ignored: true, processed: 0, duplicates: 0, unmatched: 0 });
    const result = await processNormalizedProviderEvents("postmark", events);
    return jsonOk({ received: true, processed: result.processed, duplicates: result.duplicates, unmatched: result.unmatched });
  } catch (error) {
    return handleApiError(error);
  }
}
