import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { getStore, nowIso, type BaseStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { EMAIL_TEMPLATE_ALIASES, SAMPLE_EMAIL_VARIABLES, checkEmailAccessibility, renderEmail } from "@getlayers/email-templates";
import { processWaitingAutomationRuns, startAutomationRunsForEvent, simulateAutomationRule } from "@getlayers/email-automation";
import { resetEmailSeedLock, ensureEmailSeed } from "./seed";
import { checkProviderHealth, isProviderConfigured, providerEnvStatus, sendViaProvider } from "./providers";
import { createTrackingToken, createUnsubscribeToken, verifyUnsubscribeToken } from "./tokens";
import type {
  EmailCategoryRow,
  EmailEventPayload,
  EmailMessageRow,
  EmailOutboxRow,
  EmailPreferences,
  EmailProviderRow,
  EmailResult,
  EmailTemplateRow,
  EmailTemplateVersionRow,
} from "./types";
import { DEFAULT_EMAIL_PREFERENCES } from "./types";

export interface EmailComplianceSettings {
  company_name: string;
  company_legal_name: string;
  company_address: string;
  support_email: string;
  physical_address: string;
  platform_url: string;
}

export async function getEmailComplianceSettings(store: BaseStore = getStore()): Promise<EmailComplianceSettings> {
  const row = await store.getOne<Record<string, unknown>>("system_settings", { key: "email.compliance" });
  const stored = row && row.value && typeof row.value === "object" ? (row.value as Record<string, unknown>) : {};
  const appUrl = String(stored.platform_url ?? (readEnv("NEXT_PUBLIC_PLATFORM_URL") || readEnv("NEXT_PUBLIC_APP_URL") || "https://app.abhibhideveloper.tech")).replace(/\/$/, "");
  return {
    company_name: String(stored.company_name ?? (readEnv("EMAIL_DEFAULT_FROM_NAME") || "ABHIBHIDEVELOPER")),
    company_legal_name: String(stored.company_legal_name ?? "ABHIBHIDEVELOPER Technologies"),
    company_address: String(stored.company_address ?? "ABHIBHIDEVELOPER Studio, Bengaluru, India"),
    support_email: String(stored.support_email ?? (readEnv("EMAIL_DEFAULT_REPLY_TO") || "support@abhibhideveloper.tech")),
    physical_address: String(stored.physical_address ?? stored.company_address ?? "ABHIHBHIDEVELOPER Studio, Bengaluru, India"),
    platform_url: appUrl,
  };
}

function isDemoAllowed(): boolean {
  const flag = readEnv("ALLOW_DEMO_MODE")?.toLowerCase();
  if (flag === "true" || flag === "1") return true;
  if (flag === "false" || flag === "0") return false;
  const nodeEnv = readEnv("NODE_ENV");
  return nodeEnv === "development" || nodeEnv === "test";
}

export function canonicalEmailEventKey(eventKey: string): string {
  return EMAIL_TEMPLATE_ALIASES[eventKey] ?? eventKey;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(",")}}`;
}

function nowMs(): number {
  return Date.now();
}

export function preferenceKeyForEvent(categoryKey: string, eventKey: string): keyof Omit<EmailPreferences, "user_id" | "digest_frequency" | "unsubscribed_all_at" | "updated_at"> | null {
  if (["auth", "security", "admin", "account", "system"].includes(categoryKey)) return null;
  if (categoryKey === "billing") {
    if (["billing.invoice_issued", "billing.payment_succeeded", "billing.payment_failed", "billing.refund_processed", "billing.subscription_activated", "billing.subscription_cancelled", "billing.plan_changed", "billing.trial_started"].includes(eventKey)) return null;
    return "billing_reminders";
  }
  if (categoryKey === "onboarding") return "lifecycle";
  if (categoryKey === "feature") return "product_updates";
  if (categoryKey === "product") return eventKey.startsWith("product.usage_summary") ? "usage_digests" : "product_updates";
  if (categoryKey === "service") return "lifecycle";
  if (categoryKey === "marketing" || categoryKey === "promo") return "marketing";
  if (categoryKey === "survey") return "surveys";
  return "product_updates";
}

export async function getUserEmailPreferences(userId: string, store: BaseStore = getStore()): Promise<EmailPreferences> {
  const row = await store.getOne<Record<string, unknown>>("user_email_preferences", { user_id: userId });
  return {
    user_id: userId,
    transactional: true,
    security: true,
    lifecycle: row ? Boolean(row.lifecycle) : DEFAULT_EMAIL_PREFERENCES.lifecycle,
    product_updates: row ? Boolean(row.product_updates) : DEFAULT_EMAIL_PREFERENCES.product_updates,
    billing_reminders: row ? Boolean(row.billing_reminders) : DEFAULT_EMAIL_PREFERENCES.billing_reminders,
    usage_digests: row ? Boolean(row.usage_digests) : DEFAULT_EMAIL_PREFERENCES.usage_digests,
    marketing: row ? Boolean(row.marketing) : DEFAULT_EMAIL_PREFERENCES.marketing,
    surveys: row ? Boolean(row.surveys) : DEFAULT_EMAIL_PREFERENCES.surveys,
    digest_frequency: row && ["daily", "weekly", "monthly", "never"].includes(String(row.digest_frequency)) ? (String(row.digest_frequency) as EmailPreferences["digest_frequency"]) : DEFAULT_EMAIL_PREFERENCES.digest_frequency,
    unsubscribed_all_at: row && typeof row.unsubscribed_all_at === "string" ? row.unsubscribed_all_at : null,
    ...(row?.updated_at ? { updated_at: String(row.updated_at) } : {}),
  };
}

export async function updateUserEmailPreferences(input: { userId: string; patch: Record<string, unknown>; store?: BaseStore }): Promise<EmailPreferences> {
  const store = input.store ?? getStore();
  const existing = await store.getOne<Record<string, unknown>>("user_email_preferences", { user_id: input.userId });
  const clean: Record<string, unknown> = { updated_at: nowIso(), transactional: true, security: true };
  const booleanKeys = ["lifecycle", "product_updates", "billing_reminders", "usage_digests", "marketing", "surveys"] as const;
  for (const key of booleanKeys) {
    if (typeof input.patch[key] === "boolean") clean[key] = input.patch[key];
  }
  const digest = input.patch.digest_frequency;
  if (typeof digest === "string" && ["daily", "weekly", "monthly", "never"].includes(digest)) clean.digest_frequency = digest;
  if (input.patch.unsubscribed_all_at !== undefined) clean.unsubscribed_all_at = input.patch.unsubscribed_all_at;
  if (input.patch.marketing === true) clean.unsubscribed_all_at = null;
  let row: Record<string, unknown>;
  if (existing) {
    row = (await store.updateRows("user_email_preferences", { id: existing.id }, clean))[0] ?? { ...existing, ...clean };
  } else {
    row = await store.insertRow("user_email_preferences", {
      user_id: input.userId,
      transactional: true,
      security: true,
      lifecycle: DEFAULT_EMAIL_PREFERENCES.lifecycle,
      product_updates: DEFAULT_EMAIL_PREFERENCES.product_updates,
      billing_reminders: DEFAULT_EMAIL_PREFERENCES.billing_reminders,
      usage_digests: DEFAULT_EMAIL_PREFERENCES.usage_digests,
      marketing: DEFAULT_EMAIL_PREFERENCES.marketing,
      surveys: DEFAULT_EMAIL_PREFERENCES.surveys,
      digest_frequency: DEFAULT_EMAIL_PREFERENCES.digest_frequency,
      unsubscribed_all_at: null,
      ...clean,
      created_at: nowIso(),
    });
  }
  return getUserEmailPreferences(input.userId, store);
}

export async function checkEmailPreference(input: { store?: BaseStore; userId?: string | null; category: EmailCategoryRow; eventKey: string }): Promise<{ allowed: boolean; preferenceKey: string | null; reason: string | null }> {
  const prefKey = preferenceKeyForEvent(input.category.category_key, input.eventKey);
  const always = input.category.opt_out_policy === "never" || input.category.opt_out_policy === "security" || prefKey === null;
  if (always) return { allowed: true, preferenceKey: null, reason: null };
  const prefs = input.userId ? await getUserEmailPreferences(input.userId, input.store) : { ...DEFAULT_EMAIL_PREFERENCES } as EmailPreferences;
  if (prefs.unsubscribed_all_at && prefKey !== "security" && prefKey !== "transactional") {
    return { allowed: false, preferenceKey: prefKey, reason: "skipped_by_preference" };
  }
  if (input.category.opt_out_policy === "marketing" && prefs.marketing !== true) {
    return { allowed: false, preferenceKey: prefKey, reason: "skipped_by_preference" };
  }
  if (prefKey === "marketing" && prefs.marketing !== true) return { allowed: false, preferenceKey: prefKey, reason: "skipped_by_preference" };
  if (!Boolean(prefs[prefKey])) return { allowed: false, preferenceKey: prefKey, reason: "skipped_by_preference" };
  return { allowed: true, preferenceKey: prefKey, reason: null };
}

export async function checkEmailSuppression(input: { store?: BaseStore; email: string; category: EmailCategoryRow; eventKey: string }): Promise<{ suppressed: boolean; reason: string | null }> {
  const store = input.store ?? getStore();
  const rows = await store.list<Record<string, unknown>>("email_suppressions", { email: input.email.toLowerCase() });
  const now = nowMs();
  for (const row of rows) {
    if (row.expires_at && Date.parse(String(row.expires_at)) <= now) continue;
    const reason = String(row.reason ?? "manual");
    const prefKey = preferenceKeyForEvent(input.category.category_key, input.eventKey);
    const always = input.category.opt_out_policy === "never" || input.category.opt_out_policy === "security" || prefKey === null;
    if (["bounced_hard", "invalid", "manual"].includes(reason)) return { suppressed: true, reason: "skipped_by_suppression" };
    if (["complained", "unsubscribed"].includes(reason) && !always) return { suppressed: true, reason: "skipped_by_suppression" };
  }
  return { suppressed: false, reason: null };
}

export async function checkEmailRateLimits(input: { store?: BaseStore; category: EmailCategoryRow; orgId?: string | null; userId?: string | null; email: string }): Promise<{ allowed: boolean; reason: string | null }> {
  const store = input.store ?? getStore();
  const now = nowMs();
  const rows = await store.list<EmailMessageRow>("email_messages", { category_key: input.category.category_key }, { orderBy: "created_at", ascending: false, limit: 5000 });
  const countable = rows.filter((row) => ["queued", "sent", "delivered", "opened", "clicked", "bounced", "complained"].includes(String(row.status)));
  const inWindow = (row: EmailMessageRow, ms: number): boolean => Date.parse(String(row.created_at ?? 0)) >= now - ms;
  const sameUser = (row: EmailMessageRow): boolean => (input.userId ? row.user_id === input.userId : false) || String(row.recipient_email ?? "").toLowerCase() === input.email.toLowerCase();
  const hourCount = countable.filter((row) => sameUser(row) && inWindow(row, 3_600_000)).length;
  const dayCount = countable.filter((row) => sameUser(row) && inWindow(row, 86_400_000)).length;
  const orgCount = countable.filter((row) => Boolean(input.orgId) && row.org_id === input.orgId && inWindow(row, 86_400_000)).length;
  const globalCount = countable.filter((row) => inWindow(row, 86_400_000)).length;
  if (Number(input.category.rate_limit_per_user_hour) > 0 && hourCount >= Number(input.category.rate_limit_per_user_hour)) return { allowed: false, reason: "skipped_by_rate_limit" };
  if (Number(input.category.rate_limit_per_user_day) > 0 && dayCount >= Number(input.category.rate_limit_per_user_day)) return { allowed: false, reason: "skipped_by_rate_limit" };
  if (Number(input.category.rate_limit_per_org_day) > 0 && orgCount >= Number(input.category.rate_limit_per_org_day)) return { allowed: false, reason: "skipped_by_rate_limit" };
  if (Number(input.category.rate_limit_global_day) > 0 && globalCount >= Number(input.category.rate_limit_global_day)) return { allowed: false, reason: "skipped_by_rate_limit" };
  return { allowed: true, reason: null };
}

export async function checkEmailDedupWindow(input: { store?: BaseStore; category: EmailCategoryRow; templateKey: string; email: string }): Promise<boolean> {
  if (!input.category.dedup_window_seconds || input.category.dedup_window_seconds <= 0) return true;
  const store = input.store ?? getStore();
  const cutoff = nowMs() - Number(input.category.dedup_window_seconds) * 1000;
  const rows = await store.list<EmailMessageRow>("email_messages", { template_key: input.templateKey, recipient_email: input.email.toLowerCase() }, { orderBy: "created_at", ascending: false, limit: 25 });
  return !rows.some((row) => Date.parse(String(row.created_at ?? 0)) >= cutoff && ["queued", "sent", "delivered", "opened", "clicked"].includes(String(row.status)));
}

async function resolveRecipients(input: { store: BaseStore; payload: EmailEventPayload; category: EmailCategoryRow; rowRecipient?: string | null }): Promise<Array<{ email: string; name: string | null }>> {
  const { store, payload } = input;
  const explicit: string[] = [];
  if (Array.isArray(payload.recipients)) explicit.push(...payload.recipients.map(String));
  for (const key of ["recipientOverride", "recipient", "to", "email"]) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) explicit.push(value.trim());
  }
  if (input.rowRecipient && explicit.length === 0) explicit.push(input.rowRecipient);
  const cleaned = Array.from(new Set(explicit.map((email) => email.trim().toLowerCase()).filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))));
  if (cleaned.length > 0) return cleaned.map((email) => ({ email, name: typeof payload.recipientName === "string" ? payload.recipientName : null }));
  if (typeof payload.userId === "string" && payload.userId) {
    const profile = await store.getProfile(payload.userId);
    if (profile?.email) return [{ email: profile.email.toLowerCase(), name: profile.display_name ?? null }];
  }
  if (typeof payload.orgId === "string" && payload.orgId) {
    const billing = await store.getOne<Record<string, unknown>>("billing_profiles", { org_id: payload.orgId });
    if (billing && typeof billing.billing_email === "string" && billing.billing_email) return [{ email: billing.billing_email.toLowerCase(), name: typeof billing.billing_name === "string" ? billing.billing_name : null }];
    const member = await store.getOne<Record<string, unknown>>("organization_members", { org_id: payload.orgId, role: "owner" });
    if (member && typeof member.user_id === "string") {
      const profile = await store.getProfile(member.user_id);
      if (profile?.email) return [{ email: profile.email.toLowerCase(), name: profile.display_name ?? null }];
    }
  }
  if (input.category.category_key === "admin") {
    const fromEnv = (readEnv("EMAIL_ADMIN_ALERT_RECIPIENTS") || readEnv("SECURITY_ALERT_RECIPIENTS") || readEnv("SECURITY_PRIMARY_EMAIL") || "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    if (fromEnv.length > 0) return fromEnv.map((email) => ({ email, name: null }));
  }
  return [];
}

export async function resolveEmailTemplate(input: { store?: BaseStore; eventKey: string; payload?: EmailEventPayload }): Promise<{ template: EmailTemplateRow; version: EmailTemplateVersionRow }> {
  const store = input.store ?? getStore();
  await ensureEmailSeed();
  const eventKey = canonicalEmailEventKey(input.eventKey);
  if (input.payload?.test && input.payload.versionId) {
    const version = await store.getOne<EmailTemplateVersionRow>("email_template_versions", { id: input.payload.versionId });
    if (!version) throw new AppError("NOT_FOUND", "Template version not found.", 404);
    const template = await store.getOne<EmailTemplateRow>("email_templates", { id: version.template_id });
    if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
    return { template, version };
  }
  const template = await store.getOne<EmailTemplateRow>("email_templates", { template_key: eventKey });
  if (!template) throw new AppError("NOT_FOUND", `No email template is registered for event "${eventKey}".`, 404);
  if (!input.payload?.test && template.status !== "active") throw new AppError("CONFLICT", `Email template "${eventKey}" is ${template.status} and cannot be sent.`, 409);
  if (!template.current_version_id) throw new AppError("CONFLICT", `Email template "${eventKey}" has no active version.`, 409);
  const version = await store.getOne<EmailTemplateVersionRow>("email_template_versions", { id: template.current_version_id });
  if (!version) throw new AppError("CONFLICT", `Email template "${eventKey}" active version is missing.`, 409);
  return { template, version };
}

export async function renderStoredEmail(input: {
  store?: BaseStore;
  template: EmailTemplateRow;
  version: EmailTemplateVersionRow;
  variables: Record<string, unknown>;
  recipient: { email: string; name: string | null };
  category: EmailCategoryRow;
  messageId?: string;
  eventKey: string;
  preview?: boolean;
}): Promise<{ subject: string; preheader: string; html: string; text: string; htmlHash: string; headers: Record<string, string>; accessibility: ReturnType<typeof checkEmailAccessibility> }> {
  const store = input.store ?? getStore();
  const compliance = await getEmailComplianceSettings(store);
  const prefKey = preferenceKeyForEvent(input.category.category_key, input.eventKey);
  const includeUnsubscribe = input.category.opt_out_policy !== "never" && input.category.opt_out_policy !== "security" && prefKey !== null;
  let unsubscribeUrl = `${compliance.platform_url}/dashboard/settings/email`;
  let unsubscribeToken: string | null = null;
  if (includeUnsubscribe) {
    unsubscribeToken = createUnsubscribeToken({ userId: typeof input.variables.userId === "string" ? input.variables.userId : null, email: input.recipient.email, orgId: typeof input.variables.orgId === "string" ? input.variables.orgId : null });
    if (unsubscribeToken) unsubscribeUrl = `${compliance.platform_url}/api/email/unsubscribe/${unsubscribeToken}`;
    else if (!input.preview && (["marketing", "promo", "survey"].includes(input.category.category_key) || input.category.opt_out_policy === "marketing")) {
      throw new AppError("PROVIDER_NOT_CONFIGURED", "EMAIL_UNSUBSCRIBE_SIGNING_KEY is required to send marketing emails.", 503);
    }
  }
  const variables: Record<string, unknown> = {
    recipient_name: input.recipient.name || input.recipient.email.split("@")[0] || "there",
    recipient_email_domain: input.recipient.email.split("@")[1] ?? "your account",
    company_name: compliance.company_name,
    company_legal_name: compliance.company_legal_name,
    company_address: compliance.company_address,
    app_url: compliance.platform_url,
    cta_url: `${compliance.platform_url}/dashboard`,
    unsubscribe_url: unsubscribeUrl,
    preferences_url: `${compliance.platform_url}/dashboard/settings/email`,
    ...input.variables,
    ...(input.variables.userId ? { userId: input.variables.userId } : {}),
    ...(input.variables.orgId ? { orgId: input.variables.orgId } : {}),
  };
  if (input.version.html_body.includes("{{{body_html}}}")) variables.body_html = String(input.variables.body_html ?? input.variables.body ?? "");
  const rendered = renderEmail({
    htmlTemplate: input.version.html_body,
    plainTextTemplate: input.version.plain_text_body ?? null,
    subjectTemplate: input.version.subject_line,
    preheaderTemplate: input.version.preheader_text ?? "",
    variables,
  });
  let html = rendered.html;
  const headers: Record<string, string> = {};
  if (includeUnsubscribe && unsubscribeToken) {
    headers["List-Unsubscribe"] = `<${unsubscribeUrl}>, <mailto:${compliance.support_email}?subject=unsubscribe>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  const trackingKeyAvailable = Boolean(readEnv("EMAIL_TRACKING_SIGNING_KEY"));
  if (input.category.open_tracking && input.messageId && trackingKeyAvailable && input.category.category_key !== "admin") {
    const token = createTrackingToken(input.messageId, "open");
    if (token) {
      const pixel = `<img src="${compliance.platform_url}/api/email/track/open/${input.messageId}?token=${encodeURIComponent(token)}" alt="" width="1" height="1" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`;
      html = html.replace(/<\/body>/i, `${pixel}</body>`);
    }
  }
  if (input.category.click_tracking && input.messageId && trackingKeyAvailable && input.category.category_key !== "admin") {
    const token = createTrackingToken(input.messageId, "click");
    if (token) {
      const base = `${compliance.platform_url}/api/email/track/click/${input.messageId}?token=${encodeURIComponent(token)}&url=`;
      html = html.replace(/<a\b([^>]*?)href="(https?:\/\/[^"]+)"/gi, (match, attrs: string, href: string) => {
        if (href.includes("/api/email/unsubscribe/") || href.includes("/dashboard/settings/email")) return match;
        return `<a${attrs}href="${base}${encodeURIComponent(href)}"`;
      });
    }
  }
  const accessibility = checkEmailAccessibility(html, { marketing: ["marketing", "promo", "survey"].includes(input.category.category_key) });
  return { subject: rendered.subject, preheader: rendered.preheader, html, text: rendered.text, htmlHash: sha256(html), headers, accessibility };
}

function categoryForEvent(store: BaseStore, eventKey: string, fallbackCategoryKey?: string | null): Promise<EmailCategoryRow | null> {
  return store.getOne<EmailCategoryRow>("email_categories", { category_key: fallbackCategoryKey ?? eventKey.split(".")[0] ?? "system" });
}

async function getOutboxIdempotencyKey(input: { eventKey: string; payload: EmailEventPayload; recipientEmail?: string }): Promise<string> {
  if (typeof input.payload.idempotencyKey === "string" && input.payload.idempotencyKey.trim()) return input.payload.idempotencyKey.trim().slice(0, 200);
  const variables = input.payload.variables ?? {};
  return `${input.eventKey}:${String(input.payload.orgId ?? "-")}:${String(input.payload.userId ?? "-")}:${input.recipientEmail ?? String(input.payload.recipientOverride ?? input.payload.recipient ?? input.payload.to ?? "-")}:${sha256(stableStringify(variables)).slice(0, 16)}`;
}

export interface EmitEmailResult {
  outboxId: string;
  outboxIds: string[];
  duplicate: boolean;
  status: string;
  scheduledAt: string | null;
}

export async function emitEmailEvent(eventKey: string, payload: EmailEventPayload = {}): Promise<EmitEmailResult> {
  const store = getStore();
  await ensureEmailSeed();
  const canonical = canonicalEmailEventKey(eventKey);
  let template: EmailTemplateRow | null = null;
  let category: EmailCategoryRow | null = null;
  if (payload.raw === true || canonical === "system.raw" || typeof payload.html === "string") {
    category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: String(payload.categoryKey ?? "system") });
    if (!category) category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: "system" });
  } else {
    template = await store.getOne<EmailTemplateRow>("email_templates", { template_key: canonical });
    if (!template) {
      if (typeof payload.subject === "string" && typeof payload.html === "string") {
        category = await categoryForEvent(store, canonical, payload.categoryKey);
      } else {
        throw new AppError("NOT_FOUND", `No email template is registered for event "${canonical}".`, 404);
      }
    } else {
      category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: template.category_key });
    }
  }
  if (!category) throw new AppError("NOT_FOUND", `Email category "${String(payload.categoryKey ?? canonical)}" is not configured.`, 404);
  if (category.is_enabled === false && !payload.test) {
    const scheduledAt = nowIso();
    const id = randomUUID();
    const key = await getOutboxIdempotencyKey({ eventKey: canonical, payload });
    await store.insertRow("email_outbox", {
      id,
      event_key: canonical,
      category_key: category.category_key,
      org_id: payload.orgId ?? null,
      user_id: payload.userId ?? null,
      recipient_email: payload.recipientOverride ?? payload.recipient ?? null,
      payload: { ...payload, skipReason: "category_disabled" },
      idempotency_key: key,
      scheduled_at: scheduledAt,
      status: "skipped",
      attempts: 0,
      last_error: "category_disabled",
      processed_at: nowIso(),
      created_at: nowIso(),
    });
    return { outboxId: id, outboxIds: [id], duplicate: false, status: "skipped", scheduledAt };
  }
  const recipients = await resolveRecipients({ store, payload, category, rowRecipient: typeof payload.recipientOverride === "string" ? payload.recipientOverride : null });
  const recipientList = recipients.length > 0 ? recipients : [{ email: "", name: null }];
  const baseKey = await getOutboxIdempotencyKey({ eventKey: canonical, payload, ...(recipientList[0]?.email ? { recipientEmail: recipientList[0].email } : {}) });
  const outboxIds: string[] = [];
  let firstDuplicate = false;
  let firstStatus = "pending";
  let scheduledAt = nowIso();
  const delaySeconds = Number(category.delay_seconds ?? 0);
  if (delaySeconds > 0 && !payload.test) scheduledAt = new Date(nowMs() + delaySeconds * 1000).toISOString();
  for (let i = 0; i < recipientList.length; i += 1) {
    const recipient = recipientList[i]!;
    const idempotencyKey = recipientList.length > 1 ? `${baseKey}:${sha256(recipient.email).slice(0, 10)}` : baseKey;
    const existing = await store.getOne<EmailOutboxRow>("email_outbox", { idempotency_key: idempotencyKey });
    if (existing) {
      outboxIds.push(existing.id);
      if (i === 0) {
        firstDuplicate = true;
        firstStatus = existing.status;
        scheduledAt = existing.scheduled_at ?? scheduledAt;
      }
      continue;
    }
    const id = randomUUID();
    try {
      await store.insertRow("email_outbox", {
        id,
        event_key: canonical,
        category_key: category.category_key,
        org_id: payload.orgId ?? null,
        user_id: payload.userId ?? null,
        recipient_email: recipient.email || null,
        payload: { ...payload, eventKey: canonical, recipientOverride: recipient.email || payload.recipientOverride || null, recipientName: recipient.name ?? payload.recipientName ?? null },
        idempotency_key: idempotencyKey,
        scheduled_at: scheduledAt,
        status: "pending",
        attempts: 0,
        last_error: null,
        locked_by: null,
        locked_at: null,
        created_at: nowIso(),
        processed_at: null,
      });
      outboxIds.push(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/duplicate|unique|23505/i.test(message)) {
        const raced = await store.getOne<EmailOutboxRow>("email_outbox", { idempotency_key: idempotencyKey });
        if (raced) {
          outboxIds.push(raced.id);
          if (i === 0) {
            firstDuplicate = true;
            firstStatus = raced.status;
          }
          continue;
        }
      }
      throw error;
    }
  }
  if (!payload.skipAutomation && !payload.test && !firstDuplicate) {
    await startAutomationRunsForEvent({
      store,
      eventKey: canonical,
      payload: { ...payload, outboxId: outboxIds[0], eventKey: canonical },
      emitTemplate: async (nestedEventKey: string, nestedPayload: Record<string, unknown>) => {
        const result = await emitEmailEvent(nestedEventKey, { ...(nestedPayload as EmailEventPayload), skipAutomation: true });
        return { outboxId: result.outboxId, status: result.status };
      },
    }).catch(() => undefined);
  }
  return { outboxId: outboxIds[0] ?? "", outboxIds, duplicate: firstDuplicate, status: firstStatus, scheduledAt };
}

export async function emitRawEmail(input: { categoryKey?: string; recipient: string; subject: string; html?: string | null; text?: string | null; orgId?: string | null; userId?: string | null; idempotencyKey?: string | null; metadata?: Record<string, unknown> }): Promise<EmitEmailResult> {
  const categoryKey = input.categoryKey ?? "system";
  return emitEmailEvent("system.raw", {
    raw: true,
    categoryKey,
    orgId: input.orgId ?? null,
    userId: input.userId ?? null,
    recipientOverride: input.recipient,
    subject: input.subject,
    html: input.html ?? `<p>${input.text ?? input.subject}</p>`,
    text: input.text ?? input.subject,
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
  });
}

function orderedProviders(providers: EmailProviderRow[], fixedKey?: string | null): EmailProviderRow[] {
  const usable = providers.filter((provider) => provider.is_enabled && isProviderConfigured(provider) && provider.health_status !== "down");
  const priority = (provider: EmailProviderRow): number => {
    if (fixedKey && provider.provider_key === fixedKey) return 0;
    if (provider.is_default) return 1;
    const order = ["resend", "postmark", "ses", "sendgrid", "mock", "webhook"];
    return 10 + Math.max(0, order.indexOf(provider.provider_key));
  };
  return [...usable].sort((a, b) => priority(a) - priority(b));
}

export async function selectEmailProviders(category: EmailCategoryRow, store: BaseStore = getStore()): Promise<EmailProviderRow[]> {
  const providers = await store.list<EmailProviderRow>("email_providers", {}, { orderBy: "created_at", ascending: true });
  return orderedProviders(providers, category.provider_key ?? null);
}

function sanitizeError(value: string): string {
  return value.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]").slice(0, 200);
}

async function recordProviderSendEvent(store: BaseStore, providerKey: string, success: boolean, httpStatus: number | null, errorCode: string | null, latencyMs: number): Promise<void> {
  await store.insertRow("email_provider_health_events", {
    provider_key: providerKey,
    event_type: "send",
    success,
    latency_ms: latencyMs,
    http_status: httpStatus,
    error_code: errorCode,
    metadata: {},
    created_at: nowIso(),
  }).catch(() => undefined);
}

async function finishSkipped(store: BaseStore, row: EmailOutboxRow, reason: string): Promise<EmailResult> {
  await store.updateRows("email_outbox", { id: row.id }, { status: "skipped", last_error: reason, processed_at: nowIso(), locked_by: null, locked_at: null });
  return { delivered: false, simulated: false, outboxId: row.id, status: "skipped", skippedReason: reason };
}

async function processOutboxRow(store: BaseStore, row: EmailOutboxRow): Promise<EmailResult> {
  const payload = (row.payload ?? {}) as EmailEventPayload;
  const category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: row.category_key });
  if (!category) return finishSkipped(store, row, "category_missing");
  if (category.is_enabled === false) return finishSkipped(store, row, "category_disabled");
  const eventKey = canonicalEmailEventKey(String(row.event_key ?? payload.eventKey ?? ""));
  const isRaw = payload.raw === true || eventKey === "system.raw";
  const recipients = await resolveRecipients({ store, payload, category, rowRecipient: row.recipient_email ?? null });
  if (recipients.length === 0) {
    await store.updateRows("email_outbox", { id: row.id }, { status: "dead", last_error: "recipient_unresolved", processed_at: nowIso(), locked_by: null, locked_at: null, attempts: Number(row.attempts ?? 0) + 1 });
    return { delivered: false, simulated: false, outboxId: row.id, status: "dead", skippedReason: "recipient_unresolved" };
  }
  const recipient = recipients[0]!;
  const prefCheck = await checkEmailPreference({ store, userId: row.user_id ?? payload.userId ?? null, category, eventKey });
  if (!prefCheck.allowed) return finishSkipped(store, row, prefCheck.reason ?? "skipped_by_preference");
  const suppression = await checkEmailSuppression({ store, email: recipient.email, category, eventKey });
  if (suppression.suppressed) return finishSkipped(store, row, suppression.reason ?? "skipped_by_suppression");
  const rate = await checkEmailRateLimits({ store, category, orgId: row.org_id ?? payload.orgId ?? null, userId: row.user_id ?? payload.userId ?? null, email: recipient.email });
  if (!rate.allowed) return finishSkipped(store, row, rate.reason ?? "skipped_by_rate_limit");

  let template: EmailTemplateRow | null = null;
  let version: EmailTemplateVersionRow | null = null;
  if (!isRaw) {
    try {
      const resolved = await resolveEmailTemplate({ store, eventKey, payload });
      template = resolved.template;
      version = resolved.version;
    } catch (error) {
      const message = sanitizeError(error instanceof Error ? error.message : String(error));
      await store.updateRows("email_outbox", { id: row.id }, { status: "dead", last_error: message, processed_at: nowIso(), locked_by: null, locked_at: null, attempts: Number(row.attempts ?? 0) + 1 });
      return { delivered: false, simulated: false, outboxId: row.id, status: "dead", skippedReason: message };
    }
    if (!(await checkEmailDedupWindow({ store, category, templateKey: template.template_key, email: recipient.email }))) return finishSkipped(store, row, "skipped_by_dedup");
  } else if (!(await checkEmailDedupWindow({ store, category, templateKey: "system.raw", email: recipient.email }))) {
    return finishSkipped(store, row, "skipped_by_dedup");
  }

  const messageId = randomUUID();
  const compliance = await getEmailComplianceSettings(store);
  const senderName = template?.sender_from_name || category.from_name;
  const senderEmail = template?.sender_from_email || category.from_email;
  const replyTo = template?.reply_to_email || category.reply_to_email || compliance.support_email;
  let rendered: { subject: string; preheader: string; html: string; text: string; htmlHash: string; headers: Record<string, string> };
  if (isRaw) {
    const subject = String(payload.subject ?? "Notification").replace(/[\r\n]+/g, " ").slice(0, 250);
    const html = String(payload.html ?? `<p>${String(payload.text ?? subject)}</p>`);
    const text = String(payload.text ?? html.replace(/<[^>]+>/g, " ").trim());
    rendered = { subject, preheader: subject, html, text, htmlHash: sha256(html), headers: {} };
  } else if (template && version) {
    try {
      rendered = await renderStoredEmail({
        store,
        template,
        version,
        variables: { ...(payload.variables ?? {}), userId: row.user_id ?? payload.userId ?? undefined, orgId: row.org_id ?? payload.orgId ?? undefined },
        recipient,
        category,
        messageId,
        eventKey,
      });
    } catch (error) {
      const message = sanitizeError(error instanceof Error ? error.message : String(error));
      await store.updateRows("email_outbox", { id: row.id }, { status: "dead", last_error: message, processed_at: nowIso(), locked_by: null, locked_at: null, attempts: Number(row.attempts ?? 0) + 1 });
      return { delivered: false, simulated: false, outboxId: row.id, status: "dead", skippedReason: message };
    }
  } else {
    return finishSkipped(store, row, "template_missing");
  }

  const domain = senderEmail.split("@")[1]?.toLowerCase() ?? "";
  const senderDomain = await store.getOne<Record<string, unknown>>("email_sender_domains", { domain });
  if (!senderDomain || senderDomain.verification_status !== "fully_verified") {
    const message = `sender_domain_unverified:${domain}`;
    await store.insertRow("email_messages", {
      id: messageId,
      outbox_id: row.id,
      org_id: row.org_id ?? null,
      user_id: row.user_id ?? null,
      recipient_email: recipient.email,
      recipient_name: recipient.name,
      template_key: template?.template_key ?? "system.raw",
      template_version: version?.version ?? 0,
      subject: rendered.subject,
      category_key: category.category_key,
      provider_key: "blocked",
      provider_message_id: null,
      html_body_hash: rendered.htmlHash,
      html_body_storage_key: null,
      plain_text_body: rendered.text,
      status: "failed",
      created_at: nowIso(),
      updated_at: nowIso(),
    });
    await store.updateRows("email_outbox", { id: row.id }, { status: "dead", last_error: message, processed_at: nowIso(), locked_by: null, locked_at: null, attempts: Number(row.attempts ?? 0) + 1 });
    return { delivered: false, simulated: false, outboxId: row.id, messageId, status: "dead", skippedReason: message };
  }

  await store.insertRow("email_messages", {
    id: messageId,
    outbox_id: row.id,
    org_id: row.org_id ?? null,
    user_id: row.user_id ?? null,
    recipient_email: recipient.email,
    recipient_name: recipient.name,
    template_key: template?.template_key ?? "system.raw",
    template_version: version?.version ?? 0,
    subject: rendered.subject,
    category_key: category.category_key,
    provider_key: "pending",
    provider_message_id: null,
    html_body_hash: rendered.htmlHash,
    html_body_storage_key: null,
    plain_text_body: rendered.text,
    status: "queued",
    created_at: nowIso(),
    updated_at: nowIso(),
  });

  const providers = await selectEmailProviders(category, store);
  if (providers.length === 0) {
    if (isDemoAllowed()) {
      await store.updateRows("email_messages", { id: messageId }, { provider_key: "simulated", provider_message_id: `sim-${messageId}`, status: "sent", sent_at: nowIso(), updated_at: nowIso() });
      await store.updateRows("email_outbox", { id: row.id }, { status: "sent", last_error: null, processed_at: nowIso(), locked_by: null, locked_at: null, attempts: Number(row.attempts ?? 0) + 1 });
      return { delivered: false, simulated: true, messageId, outboxId: row.id, status: "sent", providerKey: "simulated" };
    }
    const attempts = Number(row.attempts ?? 0) + 1;
    const maxRetries = 5;
    const failure = "PROVIDER_NOT_CONFIGURED";
    await store.updateRows("email_messages", { id: messageId }, { provider_key: "none", status: "failed", updated_at: nowIso() });
    if (attempts >= maxRetries) {
      await store.updateRows("email_outbox", { id: row.id }, { status: "dead", last_error: failure, attempts, processed_at: nowIso(), locked_by: null, locked_at: null });
      await store.insertRow("notifications", { org_id: row.org_id ?? null, user_id: null, audience: "admin", type: "email_dlq_exhausted", title: "Email delivery moved to DLQ", body: `Outbox item ${row.id} exhausted retries for ${failure}.`, link: "/admin/email/dlq", read_at: null, metadata: { outboxId: row.id }, created_at: nowIso() }).catch(() => undefined);
      return { delivered: false, simulated: false, messageId, outboxId: row.id, status: "dead", skippedReason: failure };
    }
    const nextAt = new Date(nowMs() + Math.min(3_600_000, 60_000 * 2 ** (attempts - 1))).toISOString();
    await store.updateRows("email_outbox", { id: row.id }, { status: "pending", last_error: failure, attempts, scheduled_at: nextAt, locked_by: null, locked_at: null });
    return { delivered: false, simulated: false, messageId, outboxId: row.id, status: "pending", skippedReason: failure };
  }

  let lastFailure = "PROVIDER_ERROR";
  let lastStatusCode: number | null = null;
  const attempts = Number(row.attempts ?? 0) + 1;
  const maxRetries = Math.max(1, Math.min(5, Number(providers[0]?.max_retries ?? 5)));
  for (const provider of providers) {
    const started = nowMs();
    const result = await sendViaProvider({
      provider,
      fromName: senderName,
      fromEmail: senderEmail,
      replyTo,
      to: [recipient.email],
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      headers: rendered.headers,
      timeoutMs: Number(provider.timeout_ms ?? 15000),
    });
    await recordProviderSendEvent(store, provider.provider_key, result.ok, result.statusCode ?? null, result.ok ? null : result.errorCode ?? "PROVIDER_ERROR", nowMs() - started);
    if (result.ok) {
      await store.updateRows("email_messages", { id: messageId }, {
        provider_key: provider.provider_key,
        provider_message_id: result.providerMessageId ?? `${provider.provider_key}-${messageId}`,
        status: "sent",
        sent_at: nowIso(),
        updated_at: nowIso(),
      });
      await store.updateRows("email_outbox", { id: row.id }, { status: "sent", last_error: null, attempts, processed_at: nowIso(), locked_by: null, locked_at: null });
      return { delivered: true, simulated: Boolean(result.simulated), messageId, outboxId: row.id, status: "sent", providerKey: provider.provider_key };
    }
    lastFailure = result.errorCode ?? "PROVIDER_ERROR";
    lastStatusCode = result.statusCode ?? null;
    if (result.permanent) {
      await store.updateRows("email_messages", { id: messageId }, {
        provider_key: provider.provider_key,
        provider_message_id: null,
        status: "bounced",
        bounced_at: nowIso(),
        bounce_type: "hard",
        bounce_reason: lastFailure,
        updated_at: nowIso(),
      });
      await store.updateRows("email_outbox", { id: row.id }, { status: "dead", last_error: lastFailure, attempts, processed_at: nowIso(), locked_by: null, locked_at: null });
      return { delivered: false, simulated: false, messageId, outboxId: row.id, status: "dead", skippedReason: lastFailure, providerKey: provider.provider_key };
    }
  }
  await store.updateRows("email_messages", { id: messageId }, { provider_key: "none", status: "failed", updated_at: nowIso() });
  if (attempts >= maxRetries) {
    await store.updateRows("email_outbox", { id: row.id }, { status: "dead", last_error: lastFailure, attempts, processed_at: nowIso(), locked_by: null, locked_at: null });
    await store.insertRow("notifications", { org_id: row.org_id ?? null, user_id: null, audience: "admin", type: "email_dlq_exhausted", title: "Email delivery moved to DLQ", body: `Outbox item ${row.id} exhausted retries for ${lastFailure} (status ${lastStatusCode ?? "none"}).`, link: "/admin/email/dlq", read_at: null, metadata: { outboxId: row.id }, created_at: nowIso() }).catch(() => undefined);
    return { delivered: false, simulated: false, messageId, outboxId: row.id, status: "dead", skippedReason: lastFailure };
  }
  const nextAt = new Date(nowMs() + Math.min(3_600_000, 60_000 * 2 ** (attempts - 1))).toISOString();
  await store.updateRows("email_outbox", { id: row.id }, { status: "pending", last_error: lastFailure, attempts, scheduled_at: nextAt, locked_by: null, locked_at: null });
  return { delivered: false, simulated: false, messageId, outboxId: row.id, status: "pending", skippedReason: lastFailure };
}

export async function processEmailOutbox(options: { outboxId?: string; limit?: number; now?: Date; store?: BaseStore } = {}): Promise<{ processed: number; results: EmailResult[] }> {
  const store = options.store ?? getStore();
  await ensureEmailSeed();
  const nowIsoStr = (options.now ?? new Date()).toISOString();
  let rows: EmailOutboxRow[];
  if (options.outboxId) {
    const row = await store.getOne<EmailOutboxRow>("email_outbox", { id: options.outboxId });
    rows = row ? [row] : [];
  } else {
    const pending = await store.list<EmailOutboxRow>("email_outbox", { status: "pending" }, { orderBy: "scheduled_at", ascending: true, limit: options.limit ?? 50 });
    rows = pending.filter((row) => !row.scheduled_at || String(row.scheduled_at) <= nowIsoStr);
  }
  const results: EmailResult[] = [];
  for (const row of rows) {
    if (row.status === "sent" || row.status === "dead" || row.status === "skipped" || row.status === "cancelled") continue;
    const claimed = await store.updateRows("email_outbox", { id: row.id, status: row.status }, { status: "processing", locked_by: "email-outbox-worker", locked_at: nowIso(), updated_at: undefined });
    if (claimed.length === 0) continue;
    try {
      results.push(await processOutboxRow(store, row));
    } catch (error) {
      const message = sanitizeError(error instanceof Error ? error.message : String(error));
      const attempts = Number(row.attempts ?? 0) + 1;
      await store.updateRows("email_outbox", { id: row.id }, { status: "pending", last_error: message, attempts, scheduled_at: new Date(nowMs() + 60_000).toISOString(), locked_by: null, locked_at: null });
      results.push({ delivered: false, simulated: false, outboxId: row.id, status: "pending", skippedReason: message });
    }
  }
  return { processed: results.length, results };
}

export async function processEmailOutboxById(outboxId: string): Promise<EmailResult> {
  const result = await processEmailOutbox({ outboxId });
  return result.results[0] ?? { delivered: false, simulated: false, outboxId, status: "missing" };
}

export async function requeueDeadLetter(input: { outboxId: string; store?: BaseStore }): Promise<EmailOutboxRow> {
  const store = input.store ?? getStore();
  const row = await store.getOne<EmailOutboxRow>("email_outbox", { id: input.outboxId });
  if (!row) throw new AppError("NOT_FOUND", "Outbox item not found.", 404);
  if (row.status !== "dead" && row.status !== "failed") throw new AppError("CONFLICT", "Only dead-letter items can be retried.", 409);
  const updated = (await store.updateRows("email_outbox", { id: row.id }, { status: "pending", attempts: 0, last_error: null, scheduled_at: nowIso(), processed_at: null, locked_by: null, locked_at: null }))[0];
  return (updated as unknown as EmailOutboxRow) ?? row;
}

export async function cancelQueuedEmail(input: { outboxId: string; store?: BaseStore }): Promise<EmailOutboxRow> {
  const store = input.store ?? getStore();
  const row = await store.getOne<EmailOutboxRow>("email_outbox", { id: input.outboxId });
  if (!row) throw new AppError("NOT_FOUND", "Outbox item not found.", 404);
  if (!["pending", "processing"].includes(String(row.status))) throw new AppError("CONFLICT", "Only pending outbox items can be cancelled.", 409);
  const updated = (await store.updateRows("email_outbox", { id: row.id }, { status: "cancelled", processed_at: nowIso(), locked_by: null, locked_at: null }))[0];
  return (updated as unknown as EmailOutboxRow) ?? row;
}

export async function runEmailProviderHealthCheck(providerKey: string, store: BaseStore = getStore()): Promise<{ provider: EmailProviderRow; success: boolean; latencyMs: number; httpStatus: number | null; errorCode: string | null }> {
  await ensureEmailSeed();
  const provider = await store.getOne<EmailProviderRow>("email_providers", { provider_key: providerKey });
  if (!provider) throw new AppError("NOT_FOUND", "Email provider not found.", 404);
  const health = await checkProviderHealth(provider);
  const status: EmailProviderRow["health_status"] = health.success ? "healthy" : health.errorCode === "ENV_NOT_CONFIGURED" || health.httpStatus === 401 || health.httpStatus === 403 ? "down" : "degraded";
  await store.insertRow("email_provider_health_events", {
    provider_key: providerKey,
    event_type: "health_check",
    success: health.success,
    latency_ms: health.latencyMs,
    http_status: health.httpStatus,
    error_code: health.errorCode,
    metadata: {},
    created_at: nowIso(),
  });
  const updated = (await store.updateRows("email_providers", { id: provider.id }, { health_status: status, last_health_check_at: nowIso(), updated_at: nowIso() }))[0] as unknown as EmailProviderRow;
  return { provider: updated ?? { ...provider, health_status: status }, ...health };
}

export async function runAllEmailProviderHealthChecks(store: BaseStore = getStore()): Promise<Array<{ providerKey: string; success: boolean; healthStatus: string }>> {
  await ensureEmailSeed();
  const providers = await store.list<EmailProviderRow>("email_providers", { is_enabled: true });
  const results = [];
  for (const provider of providers) {
    const result = await runEmailProviderHealthCheck(provider.provider_key, store);
    results.push({ providerKey: provider.provider_key, success: result.success, healthStatus: String(result.provider.health_status ?? "unknown") });
  }
  return results;
}

export function publicProviderView(provider: EmailProviderRow): Record<string, unknown> {
  const env = providerEnvStatus(provider);
  return {
    id: provider.id,
    providerKey: provider.provider_key,
    displayName: provider.display_name,
    isEnabled: Boolean(provider.is_enabled),
    isDefault: Boolean(provider.is_default),
    apiKeyEnvVar: provider.api_key_env_var,
    webhookSecretEnvVar: provider.webhook_secret_env_var ?? null,
    apiKeyConfigured: env.apiKeyConfigured,
    webhookSecretConfigured: env.webhookSecretConfigured,
    missingEnvVars: env.missingEnvVars,
    webhookUrl: env.webhookUrl,
    healthStatus: provider.health_status ?? "unknown",
    lastHealthCheckAt: provider.last_health_check_at ?? null,
    senderDomainVerified: Boolean(provider.sender_domain_verified),
    dkimVerified: Boolean(provider.dkim_verified),
    spfVerified: Boolean(provider.spf_verified),
    dmarcVerified: Boolean(provider.dmarc_verified),
    rateLimitPerSecond: provider.rate_limit_per_second ?? 100,
    rateLimitPerDay: provider.rate_limit_per_day ?? 100000,
    timeoutMs: provider.timeout_ms ?? 15000,
    maxRetries: provider.max_retries ?? 5,
    supportsOpenTracking: Boolean(provider.supports_open_tracking),
    supportsClickTracking: Boolean(provider.supports_click_tracking),
    updatedAt: provider.updated_at ?? null,
  };
}

export async function createSenderDomain(input: { domain: string; providerKey: string; store?: BaseStore }): Promise<Record<string, unknown>> {
  const store = input.store ?? getStore();
  await ensureEmailSeed();
  const domain = input.domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) throw new AppError("VALIDATION_ERROR", "Enter a valid sender domain.", 400);
  const provider = await store.getOne<EmailProviderRow>("email_providers", { provider_key: input.providerKey });
  if (!provider) throw new AppError("NOT_FOUND", "Email provider not found.", 404);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicDer = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const selector = `gl${createHash("sha256").update(`${domain}:${Date.now()}`).digest("hex").slice(0, 8)}`;
  const dkimRecords = {
    selector,
    public_key: publicDer,
    private_key_pem: privateKey.export({ type: "pkcs8", format: "pem" }),
    dns_value: `v=DKIM1; k=rsa; p=${publicDer}`,
  };
  const existing = await store.getOne<Record<string, unknown>>("email_sender_domains", { domain });
  const row = {
    domain,
    provider_key: input.providerKey,
    dkim_records: dkimRecords,
    spf_record: `v=spf1 include:amazonses.com include:_spf.resend.com include:sendgrid.net ~all`,
    dmarc_record: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}`,
    verification_status: "pending",
    dkim_verified: false,
    spf_verified: false,
    dmarc_verified: false,
    last_checked_at: null,
    updated_at: nowIso(),
  };
  const saved = existing ? (await store.updateRows("email_sender_domains", { id: existing.id }, row))[0] : await store.insertRow("email_sender_domains", { ...row, created_at: nowIso() });
  return publicSenderDomainView(saved as Record<string, unknown>);
}

export function publicSenderDomainView(row: Record<string, unknown>): Record<string, unknown> {
  const records = row.dkim_records && typeof row.dkim_records === "object" ? { ...(row.dkim_records as Record<string, unknown>) } : {};
  delete records.private_key_pem;
  return {
    id: row.id,
    domain: row.domain,
    providerKey: row.provider_key,
    dkimRecords: records,
    spfRecord: row.spf_record ?? null,
    dmarcRecord: row.dmarc_record ?? null,
    verificationStatus: row.verification_status ?? "pending",
    dkimVerified: Boolean(row.dkim_verified),
    spfVerified: Boolean(row.spf_verified),
    dmarcVerified: Boolean(row.dmarc_verified),
    lastCheckedAt: row.last_checked_at ?? null,
    dnsRecords: [
      { type: "TXT", name: `${String(records.selector ?? "mail")}._domainkey.${String(row.domain)}`, value: String(records.dns_value ?? "") },
      { type: "TXT", name: String(row.domain), value: String(row.spf_record ?? "") },
      { type: "TXT", name: `_dmarc.${String(row.domain)}`, value: String(row.dmarc_record ?? "") },
    ],
  };
}

export async function verifySenderDomain(input: { domainId: string; store?: BaseStore; resolveTxtImpl?: (host: string) => Promise<string[][]> }): Promise<Record<string, unknown>> {
  const store = input.store ?? getStore();
  const row = await store.getOne<Record<string, unknown>>("email_sender_domains", { id: input.domainId });
  if (!row) throw new AppError("NOT_FOUND", "Sender domain not found.", 404);
  const domain = String(row.domain ?? "").toLowerCase();
  const records = row.dkim_records && typeof row.dkim_records === "object" ? (row.dkim_records as Record<string, unknown>) : {};
  const selector = String(records.selector ?? "mail");
  const resolver = input.resolveTxtImpl ?? ((host: string) => resolveTxt(host));
  const txt = async (host: string): Promise<string[]> => {
    try {
      const entries = await resolver(host);
      return entries.map((parts) => parts.join(""));
    } catch {
      return [];
    }
  };
  const dkimTxt = await txt(`${selector}._domainkey.${domain}`);
  const spfTxt = await txt(domain);
  const dmarcTxt = await txt(`_dmarc.${domain}`);
  const dkimVerified = dkimTxt.some((value) => /v=DKIM1/i.test(value) || /(^|;\s*)p=/.test(value));
  const spfVerified = spfTxt.some((value) => /v=spf1/i.test(value));
  const dmarcVerified = dmarcTxt.some((value) => /v=DMARC1/i.test(value));
  const verificationStatus = dkimVerified && spfVerified && dmarcVerified ? "fully_verified" : dkimVerified ? "dkim_verified" : spfVerified ? "spf_verified" : dmarcVerified ? "dmarc_verified" : "failed";
  const updated = (await store.updateRows("email_sender_domains", { id: input.domainId }, {
    dkim_verified: dkimVerified,
    spf_verified: spfVerified,
    dmarc_verified: dmarcVerified,
    verification_status: verificationStatus,
    last_checked_at: nowIso(),
    updated_at: nowIso(),
  }))[0] as Record<string, unknown>;
  if (verificationStatus === "fully_verified") {
    await store.updateRows("email_providers", { provider_key: row.provider_key }, { sender_domain_verified: true, dkim_verified: dkimVerified, spf_verified: spfVerified, dmarc_verified: dmarcVerified, updated_at: nowIso() }).catch(() => undefined);
  }
  return publicSenderDomainView(updated ?? { ...row, verification_status: verificationStatus });
}

export async function recordEmailEvent(input: {
  store?: BaseStore;
  providerKey: string;
  providerEventId: string;
  messageId?: string | null;
  providerMessageId?: string | null;
  eventType: "delivered" | "bounced" | "complained" | "opened" | "clicked" | "unsubscribed" | "deferred";
  occurredAt?: string | null;
  bounceType?: string | null;
  bounceReason?: string | null;
  metadata?: Record<string, unknown> | null;
}): Promise<{ recorded: boolean; duplicate: boolean; messageId: string | null }> {
  const store = input.store ?? getStore();
  const existing = await store.getOne<Record<string, unknown>>("email_events", { provider_key: input.providerKey, provider_event_id: input.providerEventId });
  if (existing) return { recorded: false, duplicate: true, messageId: existing.message_id ? String(existing.message_id) : null };
  let message: EmailMessageRow | null = null;
  if (input.messageId) message = await store.getOne<EmailMessageRow>("email_messages", { id: input.messageId });
  if (!message && input.providerMessageId) message = await store.getOne<EmailMessageRow>("email_messages", { provider_message_id: input.providerMessageId });
  if (!message) return { recorded: false, duplicate: false, messageId: null };
  const occurredAt = input.occurredAt ?? nowIso();
  try {
    await store.insertRow("email_events", {
      message_id: message.id,
      org_id: message.org_id ?? null,
      user_id: message.user_id ?? null,
      event_type: input.eventType,
      provider_key: input.providerKey,
      provider_event_id: input.providerEventId,
      metadata: input.metadata ?? {},
      occurred_at: occurredAt,
      created_at: nowIso(),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/duplicate|unique|23505/i.test(msg)) return { recorded: false, duplicate: true, messageId: message.id };
    throw error;
  }
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (input.eventType === "delivered") Object.assign(patch, { status: "delivered", delivered_at: occurredAt });
  if (input.eventType === "bounced") {
    const bounceType = input.bounceType === "soft" ? "soft" : "hard";
    Object.assign(patch, { status: "bounced", bounced_at: occurredAt, bounce_type: bounceType, bounce_reason: input.bounceReason ?? "bounced" });
    if (bounceType === "hard") await store.insertRow("email_suppressions", { email: message.recipient_email.toLowerCase(), reason: "bounced_hard", added_at: nowIso(), expires_at: null, notes: "Provider hard bounce webhook" }).catch(() => undefined);
  }
  if (input.eventType === "complained") {
    Object.assign(patch, { status: "complained", complained_at: occurredAt });
    await store.insertRow("email_suppressions", { email: message.recipient_email.toLowerCase(), reason: "complained", added_at: nowIso(), expires_at: null, notes: "Provider complaint webhook" }).catch(() => undefined);
  }
  if (input.eventType === "opened") {
    Object.assign(patch, { opened_at: occurredAt, ...(message.status === "sent" || message.status === "delivered" ? { status: "opened" } : {}) });
  }
  if (input.eventType === "clicked") {
    Object.assign(patch, { first_clicked_at: occurredAt, ...(message.status === "sent" || message.status === "delivered" || message.status === "opened" ? { status: "clicked" } : {}) });
  }
  if (input.eventType === "unsubscribed") {
    Object.assign(patch, { status: "unsubscribed", unsubscribed_at: occurredAt });
    await store.insertRow("email_suppressions", { email: message.recipient_email.toLowerCase(), reason: "unsubscribed", added_at: nowIso(), expires_at: null, notes: "Unsubscribe link" }).catch(() => undefined);
  }
  await store.updateRows("email_messages", { id: message.id }, patch);
  return { recorded: true, duplicate: false, messageId: message.id };
}

export async function recordEmailTrackingEvent(input: { messageId: string; kind: "open" | "click"; store?: BaseStore; metadata?: Record<string, unknown> }): Promise<{ recorded: boolean; duplicate: boolean }> {
  const store = input.store ?? getStore();
  const message = await store.getOne<EmailMessageRow>("email_messages", { id: input.messageId });
  if (!message) throw new AppError("NOT_FOUND", "Message not found.", 404);
  const providerEventId = `track:${input.kind}:${input.messageId}`;
  const result = await recordEmailEvent({
    store,
    providerKey: "tracking",
    providerEventId,
    messageId: input.messageId,
    eventType: input.kind === "open" ? "opened" : "clicked",
    metadata: input.metadata ?? {},
  });
  return { recorded: result.recorded, duplicate: result.duplicate };
}

export async function processUnsubscribeToken(token: string, store: BaseStore = getStore()): Promise<{ unsubscribed: boolean; email: string; preferences: EmailPreferences | null }> {
  const verified = verifyUnsubscribeToken(token);
  if (!verified) throw new AppError("INVALID_SIGNATURE", "Unsubscribe token is invalid.", 401);
  await ensureEmailSeed();
  const existing = await store.list<Record<string, unknown>>("email_suppressions", { email: verified.email, reason: "unsubscribed" });
  if (existing.length === 0) {
    await store.insertRow("email_suppressions", { email: verified.email, reason: "unsubscribed", added_at: nowIso(), expires_at: null, notes: "RFC 8058 one-click unsubscribe" });
  }
  let preferences: EmailPreferences | null = null;
  if (verified.userId) {
    preferences = await updateUserEmailPreferences({ store, userId: verified.userId, patch: { marketing: false, unsubscribed_all_at: nowIso() } });
  }
  const messages = await store.list<EmailMessageRow>("email_messages", { recipient_email: verified.email }, { limit: 100 });
  void messages;
  return { unsubscribed: true, email: verified.email, preferences };
}

export async function rollupEmailAnalytics(input: { date?: string; store?: BaseStore } = {}): Promise<Array<Record<string, unknown>>> {
  const store = input.store ?? getStore();
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const rows = await store.list<EmailMessageRow>("email_messages", {}, { orderBy: "created_at", ascending: false, limit: 10000 });
  const scoped = rows.filter((row) => String(row.created_at ?? "").slice(0, 10) === date);
  const groups = new Map<string, { category_key: string; provider_key: string; sent_count: number; delivered_count: number; bounced_count: number; complained_count: number; opened_count: number; clicked_count: number; unsubscribed_count: number; failed_count: number }>();
  for (const row of scoped) {
    const key = `${row.category_key}:${row.provider_key}`;
    const group = groups.get(key) ?? { category_key: row.category_key, provider_key: row.provider_key, sent_count: 0, delivered_count: 0, bounced_count: 0, complained_count: 0, opened_count: 0, clicked_count: 0, unsubscribed_count: 0, failed_count: 0 };
    if (["sent", "delivered", "opened", "clicked", "bounced", "complained", "unsubscribed"].includes(row.status)) group.sent_count += 1;
    if (["delivered", "opened", "clicked"].includes(row.status) || row.delivered_at) group.delivered_count += 1;
    if (row.status === "bounced" || row.bounced_at) group.bounced_count += 1;
    if (row.status === "complained" || row.complained_at) group.complained_count += 1;
    if (row.opened_at || row.status === "opened") group.opened_count += 1;
    if (row.first_clicked_at || row.status === "clicked") group.clicked_count += 1;
    if (row.status === "unsubscribed" || row.unsubscribed_at) group.unsubscribed_count += 1;
    if (row.status === "failed") group.failed_count += 1;
    groups.set(key, group);
  }
  const saved: Array<Record<string, unknown>> = [];
  for (const group of groups.values()) {
    const existing = await store.getOne<Record<string, unknown>>("email_analytics_daily", { date, category_key: group.category_key, provider_key: group.provider_key });
    const row = { date, ...group, updated_at: nowIso() };
    const result = existing ? (await store.updateRows("email_analytics_daily", { id: existing.id }, row))[0] : await store.insertRow("email_analytics_daily", { ...row, created_at: nowIso() });
    if (result) saved.push(result);
  }
  return saved;
}

export async function runAutomationScheduler(now = new Date()): Promise<{ processed: number; completed: number; waiting: number; failed: number }> {
  await ensureEmailSeed();
  const result = await processWaitingAutomationRuns({
    now,
    emitTemplate: async (eventKey: string, payload: Record<string, unknown>) => {
      const emitted = await emitEmailEvent(eventKey, { ...(payload as EmailEventPayload), skipAutomation: true });
      return { outboxId: emitted.outboxId };
    },
  });
  return { processed: result.processed, completed: result.completed, waiting: result.waiting, failed: result.failed };
}

export { simulateAutomationRule, startAutomationRunsForEvent, processWaitingAutomationRuns };
export { checkEmailAccessibility, SAMPLE_EMAIL_VARIABLES };
export const checkPreferences = checkEmailPreference;
export const checkSuppression = checkEmailSuppression;
export const checkRateLimits = checkEmailRateLimits;
export const applyDedup = checkEmailDedupWindow;
export const selectProvider = selectEmailProviders;
export const renderTemplate = renderStoredEmail;
export async function resetEmailControlPlaneForTests(): Promise<void> {
  await resetEmailSeedLock();
}
