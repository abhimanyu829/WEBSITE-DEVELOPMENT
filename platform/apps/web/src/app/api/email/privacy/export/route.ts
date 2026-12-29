import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { ensureEmailSeed, getUserEmailPreferences } from "@getlayers/email-core";

export const dynamic = "force-dynamic";

/** GDPR data export: returns the authenticated user's email preference and tracking records only. */
export async function GET() {
  try {
    const auth = await requireAuthContext();
    await ensureEmailSeed();
    const store = getStore();
    const preferences = await getUserEmailPreferences(auth.userId, store);
    const messages = await store.list<Record<string, unknown>>("email_messages", { user_id: auth.userId }, { orderBy: "created_at", ascending: false, limit: 500 });
    const messageIds = new Set(messages.map((message) => String(message.id)));
    const events = await store.list<Record<string, unknown>>("email_events", {}, { orderBy: "occurred_at", ascending: false, limit: 1000 });
    const scopedEvents = events.filter((event) => messageIds.has(String(event.message_id)));
    const suppressions = await store.list<Record<string, unknown>>("email_suppressions", { email: auth.email.toLowerCase() });
    return jsonOk({
      userId: auth.userId,
      preferences,
      messages: messages.map((message) => ({
        id: message.id,
        templateKey: message.template_key,
        categoryKey: message.category_key,
        status: message.status,
        sentAt: message.sent_at ?? null,
        deliveredAt: message.delivered_at ?? null,
        openedAt: message.opened_at ?? null,
        clickedAt: message.first_clicked_at ?? null,
        bouncedAt: message.bounced_at ?? null,
        complainedAt: message.complained_at ?? null,
        unsubscribedAt: message.unsubscribed_at ?? null,
      })),
      events: scopedEvents.map((event) => ({
        messageId: event.message_id,
        eventType: event.event_type,
        providerKey: event.provider_key,
        occurredAt: event.occurred_at,
        metadata: event.metadata ?? {},
      })),
      suppressions: suppressions.map((row) => ({ reason: row.reason, addedAt: row.added_at, expiresAt: row.expires_at ?? null })),
      retention: { eventMetadataDays: 30, note: "IP address and user agent are not stored in email tracking records." },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
