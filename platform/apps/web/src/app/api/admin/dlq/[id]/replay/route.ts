import { requireAdminTotpSession } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { applyRazorpayWebhook } from "@/lib/services/billing";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const store = getStore();
    const row = (await store.listDlq(true)).find((item) => item.id === id);
    if (!row) throw new AppError("NOT_FOUND", "DLQ entry not found.", 404);
    if (row.resolved_at) return jsonOk({ resolved: true, alreadyResolved: true });
    const envelope = (row.payload ?? {}) as Record<string, unknown>;
    const eventName = String(envelope.event ?? "unknown");
    if (row.provider === "clerk") {
      const data = (envelope.data && typeof envelope.data === "object" ? envelope.data : {}) as Record<string, unknown>;
      const result = await store.applyClerkWebhookEvent(eventName, data as never);
      if (!result.handled) throw new AppError("VALIDATION_ERROR", `Unsupported Clerk event ${eventName}`, 400);
    } else if (row.provider === "razorpay") {
      const rawPayload = envelope.payload && typeof envelope.payload === "object" && "payload" in (envelope.payload as Record<string, unknown>)
        ? envelope.payload
        : envelope;
      await applyRazorpayWebhook(eventName, row.event_id, rawPayload);
    } else {
      throw new AppError("VALIDATION_ERROR", `Unsupported webhook provider ${row.provider}`, 400);
    }
    await store.resolveDlq(row.id);
    await store.writeAudit({
      org_id: null,
      actor_user_id: auth.userId,
      action: "billing.dlq_replayed",
      resource_type: "webhook_dlq",
      resource_id: row.id,
      metadata: { eventId: row.event_id, eventName },
    });
    return jsonOk({ resolved: true });
  } catch (error) {
    return handleApiError(error);
  }
}
