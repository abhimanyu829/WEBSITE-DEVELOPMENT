import { getStore, nowIso, type BaseStore } from "@getlayers/db";

export function deliverabilityScore(input: { delivered: number; bounced: number; complained: number }): number {
  const attempts = input.delivered + input.bounced + input.complained;
  if (attempts <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((input.delivered / attempts) * 10000) / 100));
}

export function bounceRate(input: { sent: number; bounced: number }): number {
  return input.sent > 0 ? Math.round((input.bounced / input.sent) * 10000) / 100 : 0;
}

export function complaintRate(input: { sent: number; complained: number }): number {
  return input.sent > 0 ? Math.round((input.complained / input.sent) * 10000) / 100 : 0;
}

export function openRate(input: { delivered: number; opened: number }): number {
  return input.delivered > 0 ? Math.round((input.opened / input.delivered) * 10000) / 100 : 0;
}

export function clickRate(input: { delivered: number; clicked: number }): number {
  return input.delivered > 0 ? Math.round((input.clicked / input.delivered) * 10000) / 100 : 0;
}

export interface DailyRollupRow {
  date: string;
  category_key: string;
  provider_key: string;
  sent_count: number;
  delivered_count: number;
  bounced_count: number;
  complained_count: number;
  opened_count: number;
  clicked_count: number;
  unsubscribed_count: number;
  failed_count: number;
}

export async function rollupDaily(input: { date?: string; store?: BaseStore } = {}): Promise<DailyRollupRow[]> {
  const store = input.store ?? getStore();
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const rows = await store.list<Record<string, unknown>>("email_messages", {}, { orderBy: "created_at", ascending: false, limit: 10000 });
  const scoped = rows.filter((row) => String(row.created_at ?? "").slice(0, 10) === date);
  const groups = new Map<string, DailyRollupRow>();
  for (const row of scoped) {
    const category = String(row.category_key ?? "system");
    const provider = String(row.provider_key ?? "unknown");
    const key = `${category}:${provider}`;
    const group = groups.get(key) ?? {
      date,
      category_key: category,
      provider_key: provider,
      sent_count: 0,
      delivered_count: 0,
      bounced_count: 0,
      complained_count: 0,
      opened_count: 0,
      clicked_count: 0,
      unsubscribed_count: 0,
      failed_count: 0,
    };
    const status = String(row.status ?? "");
    if (["sent", "delivered", "opened", "clicked", "bounced", "complained", "unsubscribed"].includes(status)) group.sent_count += 1;
    if (["delivered", "opened", "clicked"].includes(status) || row.delivered_at) group.delivered_count += 1;
    if (status === "bounced" || row.bounced_at) group.bounced_count += 1;
    if (status === "complained" || row.complained_at) group.complained_count += 1;
    if (row.opened_at || status === "opened") group.opened_count += 1;
    if (row.first_clicked_at || status === "clicked") group.clicked_count += 1;
    if (status === "unsubscribed" || row.unsubscribed_at) group.unsubscribed_count += 1;
    if (status === "failed") group.failed_count += 1;
    groups.set(key, group);
  }
  const saved: DailyRollupRow[] = [];
  for (const group of groups.values()) {
    const existing = await store.getOne<Record<string, unknown>>("email_analytics_daily", { date, category_key: group.category_key, provider_key: group.provider_key });
    const record: Record<string, unknown> = { ...group, updated_at: nowIso() };
    const result = existing
      ? (await store.updateRows("email_analytics_daily", { id: existing.id }, record))[0]
      : await store.insertRow("email_analytics_daily", { ...record, created_at: nowIso() });
    if (result) saved.push(group);
  }
  return saved;
}

export async function getEmailAnalyticsSummary(input: { store?: BaseStore; from?: string; to?: string; categoryKey?: string; providerKey?: string } = {}): Promise<{
  totals: { sent: number; delivered: number; bounced: number; complained: number; opened: number; clicked: number; unsubscribed: number; failed: number };
  rates: { deliveryRate: number; bounceRate: number; complaintRate: number; openRate: number; clickRate: number; deliverabilityScore: number };
  byCategory: Array<{ categoryKey: string; sent: number; delivered: number; bounced: number; complained: number }>;
  byProvider: Array<{ providerKey: string; sent: number; delivered: number; bounced: number; complained: number }>;
  byDay: Array<{ date: string; sent: number; delivered: number; bounced: number; complained: number }>;
  topTemplates: Array<{ templateKey: string; count: number }>;
  queueDepth: number;
  dlqCount: number;
  recentFailures: Array<{ id: string; eventKey: string; categoryKey: string; attempts: number; lastError: string | null; status: string; updatedAt: string | null }>;
}> {
  const store = input.store ?? getStore();
  const all = await store.list<Record<string, unknown>>("email_messages", {}, { orderBy: "created_at", ascending: false, limit: 20000 });
  const fromMs = input.from ? Date.parse(input.from) : null;
  const toMs = input.to ? Date.parse(input.to) : null;
  const rows = all.filter((row) => {
    if (input.categoryKey && String(row.category_key) !== input.categoryKey) return false;
    if (input.providerKey && String(row.provider_key) !== input.providerKey) return false;
    const created = Date.parse(String(row.created_at ?? 0));
    if (fromMs !== null && Number.isFinite(fromMs) && created < fromMs) return false;
    if (toMs !== null && Number.isFinite(toMs) && created > toMs) return false;
    return true;
  });
  const totals = { sent: 0, delivered: 0, bounced: 0, complained: 0, opened: 0, clicked: 0, unsubscribed: 0, failed: 0 };
  const categoryMap = new Map<string, { categoryKey: string; sent: number; delivered: number; bounced: number; complained: number }>();
  const providerMap = new Map<string, { providerKey: string; sent: number; delivered: number; bounced: number; complained: number }>();
  const dayMap = new Map<string, { date: string; sent: number; delivered: number; bounced: number; complained: number }>();
  const templateMap = new Map<string, number>();
  for (const row of rows) {
    const status = String(row.status ?? "");
    const delivered = ["delivered", "opened", "clicked"].includes(status) || Boolean(row.delivered_at);
    const sent = ["sent", "delivered", "opened", "clicked", "bounced", "complained", "unsubscribed"].includes(status);
    const bounced = status === "bounced" || Boolean(row.bounced_at);
    const complained = status === "complained" || Boolean(row.complained_at);
    if (sent) {
      totals.sent += 1;
      for (const map of [categoryMap, providerMap, dayMap]) {
        void map;
      }
    }
    if (delivered) totals.delivered += 1;
    if (bounced) totals.bounced += 1;
    if (complained) totals.complained += 1;
    if (row.opened_at || status === "opened") totals.opened += 1;
    if (row.first_clicked_at || status === "clicked") totals.clicked += 1;
    if (status === "unsubscribed" || row.unsubscribed_at) totals.unsubscribed += 1;
    if (status === "failed") totals.failed += 1;
    const categoryKey = String(row.category_key ?? "system");
    const providerKey = String(row.provider_key ?? "unknown");
    const date = String(row.created_at ?? "").slice(0, 10);
    if (sent) {
      const c = categoryMap.get(categoryKey) ?? { categoryKey, sent: 0, delivered: 0, bounced: 0, complained: 0 };
      c.sent += 1; if (delivered) c.delivered += 1; if (bounced) c.bounced += 1; if (complained) c.complained += 1;
      categoryMap.set(categoryKey, c);
      const p = providerMap.get(providerKey) ?? { providerKey, sent: 0, delivered: 0, bounced: 0, complained: 0 };
      p.sent += 1; if (delivered) p.delivered += 1; if (bounced) p.bounced += 1; if (complained) p.complained += 1;
      providerMap.set(providerKey, p);
      const d = dayMap.get(date) ?? { date, sent: 0, delivered: 0, bounced: 0, complained: 0 };
      d.sent += 1; if (delivered) d.delivered += 1; if (bounced) d.bounced += 1; if (complained) d.complained += 1;
      dayMap.set(date, d);
      const templateKey = String(row.template_key ?? "unknown");
      templateMap.set(templateKey, (templateMap.get(templateKey) ?? 0) + 1);
    }
  }
  const outbox = await store.list<Record<string, unknown>>("email_outbox", {}, { orderBy: "created_at", ascending: false, limit: 500 });
  const pending = outbox.filter((row) => row.status === "pending" || row.status === "processing");
  const dead = outbox.filter((row) => row.status === "dead" || row.status === "failed" || row.status === "skipped");
  return {
    totals,
    rates: {
      deliveryRate: totals.sent > 0 ? Math.round((totals.delivered / totals.sent) * 10000) / 100 : 0,
      bounceRate: bounceRate({ sent: totals.sent, bounced: totals.bounced }),
      complaintRate: complaintRate({ sent: totals.sent, complained: totals.complained }),
      openRate: openRate({ delivered: totals.delivered, opened: totals.opened }),
      clickRate: clickRate({ delivered: totals.delivered, clicked: totals.clicked }),
      deliverabilityScore: deliverabilityScore({ delivered: totals.delivered, bounced: totals.bounced, complained: totals.complained }),
    },
    byCategory: [...categoryMap.values()],
    byProvider: [...providerMap.values()],
    byDay: [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    topTemplates: [...templateMap.entries()].map(([templateKey, count]) => ({ templateKey, count })).sort((a, b) => b.count - a.count).slice(0, 5),
    queueDepth: pending.length,
    dlqCount: dead.length,
    recentFailures: [...outbox.filter((row) => ["dead", "failed", "skipped"].includes(String(row.status)))].slice(0, 10).map((row) => ({
      id: String(row.id),
      eventKey: String(row.event_key ?? ""),
      categoryKey: String(row.category_key ?? ""),
      attempts: Number(row.attempts ?? 0),
      lastError: row.last_error ? String(row.last_error) : null,
      status: String(row.status ?? ""),
      updatedAt: row.processed_at ? String(row.processed_at) : row.created_at ? String(row.created_at) : null,
    })),
  };
}
