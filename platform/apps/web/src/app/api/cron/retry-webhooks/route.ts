import { getStore, nowIso } from "@getlayers/db";
import type { JsonObject, WebhookDlqRow } from "@getlayers/shared";
import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { applyRazorpayWebhook } from "@/lib/services/billing";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Retries unresolved webhook DLQ entries (max 5 attempts) for Razorpay and Clerk. */
async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const store = getStore();
    const entries = await store.listDlq(false);
    let resolved = 0;
    let failed = 0;
    for (const entry of entries) {
      if (entry.attempts >= 5) continue;
      try {
        const payload = (entry.payload ?? {}) as JsonObject;
        if (entry.provider === "razorpay") {
          const rawPayload = payload.payload && typeof payload.payload === "object" && "payload" in (payload.payload as Record<string, unknown>)
            ? payload.payload
            : payload;
          await applyRazorpayWebhook(String(payload.event ?? "unknown"), entry.event_id, rawPayload);
        } else if (entry.provider === "clerk") {
          const eventType = String(payload.event ?? "unknown");
          const data = (payload.data && typeof payload.data === "object" ? payload.data : {}) as JsonObject;
          const result = await store.applyClerkWebhookEvent(eventType, data);
          if (!result.handled) throw new Error(`Unsupported Clerk event ${eventType}`);
        } else {
          throw new Error(`Unsupported webhook provider ${entry.provider}`);
        }
        await store.resolveDlq(entry.id);
        resolved += 1;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : "Replay failed";
        await store.update<WebhookDlqRow>("webhook_dlq", { id: entry.id }, {
          attempts: entry.attempts + 1,
          last_attempt_at: nowIso(),
          error: message,
        } as never);
      }
    }
    logEvent("info", "cron.retry_webhooks", { requestId, entries: entries.length, resolved, failed });
    return jsonOk({ job: "retry-dlq-webhooks", entries: entries.length, resolved, failed });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function POST(request: Request) {
  return run(request);
}

export async function GET(request: Request) {
  return run(request);
}
