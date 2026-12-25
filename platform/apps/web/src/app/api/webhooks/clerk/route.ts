import { AppError } from "@getlayers/shared";
import { env } from "@/lib/env";
import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { processClerkWebhookEvent, verifyClerkWebhook } from "@/lib/services/clerk-webhook";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
const MAX_CLERK_WEBHOOK_BYTES = 1_000_000;

/**
 * Clerk webhook endpoint. The raw body is read as text and verified with Svix
 * before JSON parsing. Idempotency is enforced on the svix-id (provider,event_id)
 * inside webhook_events. Nine identity/organization/membership events handled.
 */
export async function POST(request: Request) {
  const { requestId, ip } = requestContext(request);
  try {
    await enforceRateLimit(`webhook:clerk:${ip ?? "unknown"}`, 120, 60_000, "Too many Clerk webhook requests.");
    const declaredLength = Number(request.headers.get("content-length") ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_CLERK_WEBHOOK_BYTES) {
      throw new AppError("VALIDATION_ERROR", "Clerk webhook body is too large.", 413);
    }
    const rawBody = await request.text();
    if (rawBody.length > MAX_CLERK_WEBHOOK_BYTES) throw new AppError("VALIDATION_ERROR", "Clerk webhook body is too large.", 413);
    const eventId = request.headers.get("svix-id") ?? "";
    const event = verifyClerkWebhook(
      rawBody,
      {
        "svix-id": eventId,
        "svix-timestamp": request.headers.get("svix-timestamp") ?? "",
        "svix-signature": request.headers.get("svix-signature") ?? "",
      },
      env.clerkWebhookSigningSecret,
    );
    if (!eventId) throw new AppError("VALIDATION_ERROR", "Missing svix-id header.", 400);
    const result = await processClerkWebhookEvent(eventId, event.type, event.data);
    logEvent("info", "clerk.webhook.processed", { requestId, ip, eventId, eventType: event.type, duplicate: result.duplicate, handled: result.handled });
    return jsonOk({ received: true, duplicate: result.duplicate, handled: result.handled });
  } catch (error) {
    logEvent("warn", "clerk.webhook.rejected", { requestId, ip, error: error instanceof Error ? error.message : String(error) });
    return handleApiError(error, requestId);
  }
}
