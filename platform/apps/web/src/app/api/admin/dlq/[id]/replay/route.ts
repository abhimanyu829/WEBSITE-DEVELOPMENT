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
    const { id } = await ctx.params;
    const store = getStore();
    const row = (await store.listDlq(true)).find((item) => item.id === id);
    if (!row) throw new AppError("NOT_FOUND", "DLQ entry not found.", 404);
    if (row.resolved_at) return jsonOk({ resolved: true, alreadyResolved: true });
    const eventName = String((row.payload as any)?.event ?? "unknown");
    await applyRazorpayWebhook(eventName, row.event_id, row.payload);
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
