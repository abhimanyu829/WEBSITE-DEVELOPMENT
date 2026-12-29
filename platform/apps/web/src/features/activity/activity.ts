import { getStore } from "@getlayers/db";
import { AppError, type JsonObject } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";

export interface ActivityInput {
  orgId: string;
  userId: string | null;
  eventType: string;
  entityType?: string | null;
  entityId?: string | null;
  projectId?: string | null;
  metadata?: JsonObject | null;
}

export const ACTIVITY_TYPES = [
  "project_created",
  "project_renamed",
  "project_duplicated",
  "project_archived",
  "project_deleted",
  "asset_downloaded",
  "prompt_copied",
  "generation_requested",
  "credits_spent",
  "credits_earned",
  "coupon_redeemed",
  "referral_clicked",
  "referral_conversion",
  "integration_connected",
  "integration_revoked",
  "deployment_started",
  "deployment_completed",
  "domain_connected",
  "domain_verified",
  "subscription_changed",
] as const;

/** Single writer for user_activity_events. No feature writes directly to the table. */
export async function recordActivity(input: ActivityInput): Promise<{ id: string }> {
  await ensureExtensionSeed();
  const row = await getStore().insertRow("user_activity_events", {
    org_id: input.orgId,
    user_id: input.userId,
    event_type: input.eventType,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
    project_id: input.projectId ?? null,
    metadata: input.metadata ?? null,
  });
  return { id: String(row.id) };
}

export interface ActivityFilters {
  types?: string[];
  from?: string | null;
  to?: string | null;
  projectId?: string | null;
  entityId?: string | null;
  limit?: number;
}

export async function queryActivity(orgId: string, filters: ActivityFilters = {}): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const filter: Record<string, string | string[] | undefined> = { org_id: orgId };
  if (filters.types && filters.types.length > 0) filter.event_type = filters.types;
  if (filters.projectId) filter.project_id = filters.projectId;
  if (filters.entityId) filter.entity_id = filters.entityId;
  const rows = await getStore().list<Record<string, unknown>>("user_activity_events", filter, { orderBy: "created_at", ascending: false, limit: filters.limit ?? 200 });
  return rows.filter((row) => {
    const created = String(row.created_at ?? "");
    if (filters.from && created < filters.from) return false;
    if (filters.to && created > filters.to) return false;
    return true;
  });
}

export interface NotifyInput {
  orgId: string;
  userId?: string | null;
  audience?: "user" | "admin";
  type: string;
  title: string;
  body?: string;
  link?: string;
  metadata?: JsonObject;
}

async function dispatchExternalChannels(input: NotifyInput): Promise<void> {
  // Optional channels. Failures never block the in-app notification.
  try {
    const { readEnv } = await import("@getlayers/shared/env");
    const slackUrl = readEnv("SLACK_WEBHOOK_URL");
    const webhookUrl = readEnv("NOTIFICATION_WEBHOOK_URL");
    const payload = JSON.stringify({ type: input.type, title: input.title, body: input.body ?? "", link: input.link ?? null, audience: input.audience ?? "user" });
    if (slackUrl && input.audience === "admin") {
      await fetch(slackUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: `[ABHIBHIDEVELOPER Admin] ${input.title}${input.body ? ` — ${input.body}` : ""}` }), signal: AbortSignal.timeout(8_000) }).catch(() => undefined);
    }
    if (webhookUrl) {
      await fetch(webhookUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: payload, signal: AbortSignal.timeout(8_000) }).catch(() => undefined);
    }
  } catch {
    // best effort external delivery; persisted in-app notification is the source of truth
  }
}

export async function notify(input: NotifyInput): Promise<{ id: string }> {
  await ensureExtensionSeed();
  const store = getStore();
  if (input.userId) {
    const prefs = await store.list<Record<string, unknown>>("notification_preferences", { org_id: input.orgId, user_id: input.userId, type: input.type });
    const disabledInApp = prefs.some((p) => p.channel === "in_app" && p.enabled === false);
    if (disabledInApp) return { id: "" };
  }
  const row = await store.insertRow("notifications", {
    org_id: input.orgId,
    user_id: input.userId ?? null,
    audience: input.audience ?? "user",
    type: input.type,
    title: input.title,
    body: input.body ?? null,
    link: input.link ?? null,
    read_at: null,
    metadata: input.metadata ?? null,
  });
  if (input.userId) {
    const prefs = await store.list<Record<string, unknown>>("notification_preferences", { org_id: input.orgId, user_id: input.userId, type: input.type, channel: "email" });
    const emailEnabled = prefs.some((preference) => preference.enabled === true);
    if (emailEnabled) {
      void import("@getlayers/email-core")
        .then(({ emitEmailEvent }) =>
          emitEmailEvent("system.notification", {
            orgId: input.orgId,
            ...(input.userId ? { userId: input.userId } : {}),
            idempotencyKey: `notification:${String(row.id)}`,
            variables: {
              notification_title: input.title,
              notification_body: input.body ?? input.title,
              ...(input.link && input.link.startsWith("http") ? { cta_url: input.link } : {}),
            },
          }),
        )
        .catch(() => undefined);
    }
  }
  void dispatchExternalChannels(input);
  return { id: String(row.id) };
}

export async function notifyAdmins(orgId: string, input: Omit<NotifyInput, "orgId" | "userId" | "audience">): Promise<{ id: string }> {
  return notify({ ...input, orgId, userId: null, audience: "admin" });
}

export async function listNotifications(orgId: string, userId: string, options: { audience?: "user" | "admin" | "all"; limit?: number; isAdmin?: boolean } = {}): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const rows = await getStore().list<Record<string, unknown>>("notifications", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: options.limit ?? 100 });
  const audience = options.audience ?? "user";
  return rows.filter((row) => {
    if (audience === "admin") return options.isAdmin === true && row.audience === "admin";
    if (row.audience === "admin") return options.isAdmin === true && audience === "all";
    if (row.audience && row.audience !== "user") return false;
    return row.user_id === userId || row.user_id === null;
  });
}

export async function markNotificationRead(orgId: string, userId: string, id: string): Promise<void> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("notifications", { org_id: orgId, id });
  if (!row) return;
  if (row.audience && row.audience !== "user") return;
  if (row.user_id !== null && row.user_id !== undefined && String(row.user_id) !== userId) return;
  await store.updateRows("notifications", { org_id: orgId, id }, { read_at: new Date().toISOString() });
}

export async function unreadNotificationCount(orgId: string, userId: string): Promise<number> {
  const rows = await listNotifications(orgId, userId, { limit: 200 });
  return rows.filter((row) => !row.read_at && (row.user_id === userId || row.user_id === null)).length;
}

export async function setNotificationPreference(orgId: string, userId: string, type: string, channel: string, enabled: boolean): Promise<void> {
  await ensureExtensionSeed();
  const store = getStore();
  const existing = await store.getOne<{ id: string }>("notification_preferences", { org_id: orgId, user_id: userId, type, channel });
  if (existing) await store.updateRows("notification_preferences", { id: existing.id }, { enabled });
  else await store.insertRow("notification_preferences", { org_id: orgId, user_id: userId, type, channel, enabled });
}

export function assertOrgAccess(orgId: string, resourceOrgId: string): void {
  if (orgId !== resourceOrgId) throw new AppError("FORBIDDEN", "You do not have access to this resource.", 403);
}
