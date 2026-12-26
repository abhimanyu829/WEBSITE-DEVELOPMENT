import { createHash } from "node:crypto";
import { getStore, nowIso } from "@getlayers/db";
import { handleApiError, jsonOk, readBodyText } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { env } from "@/lib/env";
import { enforceRateLimit } from "@/lib/rate-limit";
import { applyRazorpayWebhook, verifyWebhookSignature } from "@/lib/services/billing";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const { requestId, ip } = requestContext(request);
  try {
    await enforceRateLimit(`webhook-razorpay:${ip ?? "unknown"}`, 120, 60_000, "Too many webhook requests.");
    const rawBody = await readBodyText(request, 1_000_000);
    const signature = request.headers.get("x-razorpay-signature");
    if (!env.razorpayWebhookSecret) {
      logEvent("error", "razorpay.webhook_secret_missing", { requestId });
      return Response.json({ error: { code: "PAYMENT_ERROR", message: "Webhook secret is not configured." } }, { status: 503 });
    }
    if (!verifyWebhookSignature(rawBody, signature)) {
      logEvent("warn", "razorpay.webhook_bad_signature", { requestId, ip: requestContext(request).ip });
      return Response.json({ error: { code: "INVALID_SIGNATURE", message: "Invalid webhook signature." } }, { status: 401 });
    }
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "Webhook body is not valid JSON." } }, { status: 400 });
    }
    const eventName = String(payload?.event ?? "unknown");
    const fallback = createHash("sha256").update(rawBody).digest("hex").slice(0, 40);
    const eventId = String(request.headers.get("x-razorpay-event-id") ?? payload?.id ?? payload?.event_id ?? fallback);
    const store = getStore();
    const recorded = await store.recordWebhookEvent(eventId, "razorpay", eventName);
    if (recorded.duplicate) {
      logEvent("info", "razorpay.webhook_duplicate", { requestId, eventId, eventName });
      return jsonOk({ received: true, duplicate: true });
    }
    try {
      await applyRazorpayWebhook(eventName, eventId, payload);
      await store.finishWebhookEvent(eventId, "processed");
      logEvent("info", "razorpay.webhook_processed", { requestId, eventId, eventName });
      return jsonOk({ received: true, processed: true });
    } catch (processingError) {
      const message = processingError instanceof Error ? processingError.message : "Webhook processing failed";
      await store.finishWebhookEvent(eventId, "failed", message);
      await store.addDlq({ provider: "razorpay", eventId, payload: { event: eventName, payload }, error: message });
      logEvent("error", "razorpay.webhook_failed", { requestId, eventId, eventName, error: message });
      return Response.json({ error: { code: "INTERNAL_ERROR", message: "Webhook processing failed and was queued for retry." } }, { status: 500 });
    }
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function GET() {
  return jsonOk({ status: "webhook endpoint", time: nowIso() });
}
