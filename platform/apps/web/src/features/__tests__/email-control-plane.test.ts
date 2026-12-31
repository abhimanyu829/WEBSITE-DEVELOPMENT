vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requireAdminTotpSession: async () => ({
      id: "test-totp-session",
      enrollmentId: "test-enrollment",
      email: "demo@abhibhideveloper.tech",
      deviceFingerprintHash: "a".repeat(64),
      createdAt: new Date(),
      lastActivityAt: new Date(),
      expiresAt: new Date(Date.now() + 1_800_000),
      absoluteExpiresAt: new Date(Date.now() + 7_200_000),
    }),
  };
});

import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const saved = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

let tempDir = "";
let db: typeof import("@getlayers/db");
let core: typeof import("@getlayers/email-core");
let automation: typeof import("@getlayers/email-automation");
let analytics: typeof import("@getlayers/email-analytics");
let authModule: typeof import("@/lib/auth");
let billingEmail: typeof import("@/features/billing/email");
let lifecycle: typeof import("@/features/email/lifecycle");
let service: typeof import("@/features/email/service");
let templatesRoute: typeof import("@/app/api/admin/email/templates/route");
let templateDetailRoute: typeof import("@/app/api/admin/email/templates/[id]/route");
let templatePreviewRoute: typeof import("@/app/api/admin/email/templates/[id]/preview/route");
let templateTestRoute: typeof import("@/app/api/admin/email/templates/[id]/test-send/route");
let templateApproveRoute: typeof import("@/app/api/admin/email/templates/[id]/approve/route");
let providersRoute: typeof import("@/app/api/admin/email/providers/route");
let analyticsRoute: typeof import("@/app/api/admin/email/analytics/route");
let preferencesRoute: typeof import("@/app/api/email/preferences/route");
let eventsRoute: typeof import("@/app/api/email/events/route");
let unsubscribeRoute: typeof import("@/app/api/email/unsubscribe/[token]/route");
let openRoute: typeof import("@/app/api/email/track/open/[messageId]/route");
let clickRoute: typeof import("@/app/api/email/track/click/[messageId]/route");
let resendWebhook: typeof import("@/app/api/webhooks/resend/route");
let sendgridWebhook: typeof import("@/app/api/webhooks/sendgrid/route");
let postmarkWebhook: typeof import("@/app/api/webhooks/postmark/route");
let sesWebhook: typeof import("@/app/api/webhooks/ses/route");
let outboxCron: typeof import("@/app/api/cron/email-outbox-consumer/route");
let activity: typeof import("@/features/activity/activity");

const SECRETS = {
  RESEND_WEBHOOK_SECRET: "resend-test-secret",
  SENDGRID_WEBHOOK_SECRET: "sendgrid-test-secret",
  POSTMARK_WEBHOOK_SECRET: "postmark-test-secret",
  AWS_SES_WEBHOOK_SECRET: "ses-test-secret",
  EMAIL_TRACKING_SIGNING_KEY: "tracking-test-secret",
  EMAIL_UNSUBSCRIBE_SIGNING_KEY: "unsubscribe-test-secret",
  CRON_SECRET: "cron-test-secret",
  EMAIL_INTERNAL_SECRET: "internal-test-secret",
  RESEND_API_KEY: "resend-secret-value-never-return",
};

function suffix(): string {
  return randomUUID().slice(0, 8);
}

function ctx<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

async function configureProviders(defs: Array<{ key: string; metadata?: Record<string, unknown>; isDefault?: boolean; health?: string }>): Promise<void> {
  const store = db.getStore();
  const existing = await store.list<Record<string, unknown>>("email_providers", {});
  for (const row of existing) {
    await store.updateRows("email_providers", { id: row.id }, { is_enabled: false, is_default: false, updated_at: new Date().toISOString() });
  }
  for (const def of defs) {
    const found = existing.find((row) => row.provider_key === def.key);
    const fields = {
      provider_key: def.key,
      display_name: def.key,
      is_enabled: true,
      is_default: Boolean(def.isDefault),
      api_key_env_var: "MOCK_KEY",
      webhook_secret_env_var: null,
      sender_domain_verified: true,
      dkim_verified: true,
      spf_verified: true,
      dmarc_verified: true,
      health_status: def.health ?? "healthy",
      last_health_check_at: new Date().toISOString(),
      rate_limit_per_second: 100,
      rate_limit_per_day: 100000,
      timeout_ms: 5000,
      max_retries: 5,
      supports_open_tracking: true,
      supports_click_tracking: true,
      webhook_url: null,
      metadata: def.metadata ?? { adapter: "mock" },
      updated_at: new Date().toISOString(),
    };
    if (found) await store.updateRows("email_providers", { id: found.id }, fields);
    else await store.insertRow("email_providers", { ...fields, created_at: new Date().toISOString() });
  }
}

async function createOrgUser(options: { plan?: string; periodEnd?: string | null; planStatus?: string; marketing?: boolean; lifecycle?: boolean } = {}): Promise<{ orgId: string; userId: string; email: string; auth: { orgId: string; userId: string; email: string; role: "owner"; plan: string; displayName: string; isPlatformAdmin: boolean; isElevatedAdmin: boolean; securityPermissions: string[]; isDemo: boolean } }> {
  const store = db.getStore();
  const orgId = `email-org-${suffix()}`;
  const userId = `email-user-${suffix()}`;
  const email = `user-${suffix()}@example.test`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id: orgId,
    clerk_org_id: null,
    name: "Email Test Workspace",
    slug: `email-${suffix()}`,
    plan: options.plan ?? "pro",
    plan_status: options.planStatus ?? "active",
    plan_source: "test",
    plan_current_period_end: options.periodEnd === undefined ? null : options.periodEnd,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.insertRow("profiles", { id: userId, clerk_user_id: null, email, display_name: "Email Tester", avatar_url: null, is_platform_admin: false, created_at: now, updated_at: now });
  await store.insertRow("organization_members", { org_id: orgId, user_id: userId, role: "owner", created_at: now });
  if (options.marketing !== undefined || options.lifecycle !== undefined) {
    await core.updateUserEmailPreferences({ userId, patch: { ...(options.marketing !== undefined ? { marketing: options.marketing } : {}), ...(options.lifecycle !== undefined ? { lifecycle: options.lifecycle } : {}) } });
  }
  return {
    orgId, userId, email,
    auth: { orgId, userId, email, role: "owner", plan: "pro", displayName: "Email Tester", isPlatformAdmin: false, isElevatedAdmin: false, securityPermissions: [], isDemo: false },
  };
}

async function sendEvent(eventKey: string, payload: Record<string, unknown>): Promise<{ outboxId: string; result: Awaited<ReturnType<typeof core.processEmailOutboxById>>; emitted: Awaited<ReturnType<typeof core.emitEmailEvent>> }> {
  const emitted = await core.emitEmailEvent(eventKey, { idempotencyKey: `test-${suffix()}`, ...payload } as never);
  const result = await core.processEmailOutboxById(emitted.outboxId);
  return { outboxId: emitted.outboxId, result, emitted };
}

function svixHeaders(id: string, timestamp: string, body: string, secret: string): Headers {
  const signature = createHmac("sha256", secret).update(`${id}.${timestamp}.${body}`).digest("base64");
  return new Headers({ "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` });
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-email-control-"));
  setEnv("NODE_ENV", "test");
  setEnv("LOCAL_DATA_FILE", join(tempDir, "store.json"));
  setEnv("ALLOW_DEMO_MODE", "true");
  setEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  setEnv("NEXT_PUBLIC_PLATFORM_URL", "http://localhost:3000");
  setEnv("SUPABASE_URL", undefined);
  setEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
  setEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  setEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", undefined);
  setEnv("CLERK_SECRET_KEY", undefined);
  setEnv("BILLING_EMAIL_WEBHOOK_URL", undefined);
  setEnv("BILLING_EMAIL_WEBHOOK_TOKEN", undefined);
  for (const [key, value] of Object.entries(SECRETS)) setEnv(key, value);
  for (const key of ["SENDGRID_API_KEY", "POSTMARK_API_TOKEN", "AWS_SES_ACCESS_KEY_ID", "AWS_SES_SECRET_ACCESS_KEY"]) setEnv(key, undefined);
  db = await import("@getlayers/db");
  db.resetStoreCache();
  core = await import("@getlayers/email-core");
  automation = await import("@getlayers/email-automation");
  analytics = await import("@getlayers/email-analytics");
  authModule = await import("@/lib/auth");
  billingEmail = await import("@/features/billing/email");
  lifecycle = await import("@/features/email/lifecycle");
  service = await import("@/features/email/service");
  templatesRoute = await import("@/app/api/admin/email/templates/route");
  templateDetailRoute = await import("@/app/api/admin/email/templates/[id]/route");
  templatePreviewRoute = await import("@/app/api/admin/email/templates/[id]/preview/route");
  templateTestRoute = await import("@/app/api/admin/email/templates/[id]/test-send/route");
  templateApproveRoute = await import("@/app/api/admin/email/templates/[id]/approve/route");
  providersRoute = await import("@/app/api/admin/email/providers/route");
  analyticsRoute = await import("@/app/api/admin/email/analytics/route");
  preferencesRoute = await import("@/app/api/email/preferences/route");
  eventsRoute = await import("@/app/api/email/events/route");
  unsubscribeRoute = await import("@/app/api/email/unsubscribe/[token]/route");
  openRoute = await import("@/app/api/email/track/open/[messageId]/route");
  clickRoute = await import("@/app/api/email/track/click/[messageId]/route");
  resendWebhook = await import("@/app/api/webhooks/resend/route");
  sendgridWebhook = await import("@/app/api/webhooks/sendgrid/route");
  postmarkWebhook = await import("@/app/api/webhooks/postmark/route");
  sesWebhook = await import("@/app/api/webhooks/ses/route");
  outboxCron = await import("@/app/api/cron/email-outbox-consumer/route");
  activity = await import("@/features/activity/activity");
  await core.ensureEmailSeed();
  const store = db.getStore();
  const existing = await store.list<Record<string, unknown>>("email_templates", { template_key: "billing.subscription_activated" });
  expect(existing.length).toBe(1);
});

afterAll(() => {
  db?.resetStoreCache();
  for (const [key, value] of saved.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (tempDir) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 });
});

describe("Enterprise email control plane", () => {
  it("seeds 30+ premium templates and renders accessible HTML + plain text with compliance headers", async () => {
    await core.ensureEmailSeed();
    const store = db.getStore();
    const templates = await store.list<Record<string, unknown>>("email_templates", {}, { limit: 200 });
    expect(templates.length).toBeGreaterThanOrEqual(30);
    const checked = new Set<string>();
    for (const template of templates) {
      let resolved: Awaited<ReturnType<typeof core.resolveEmailTemplate>>;
      try {
        resolved = await core.resolveEmailTemplate({ eventKey: String(template.template_key) });
      } catch {
        continue;
      }
      const category = await store.getOne<Record<string, unknown>>("email_categories", { category_key: String(resolved.template.category_key) });
      expect(category).toBeTruthy();
      const rendered = await core.renderStoredEmail({
        template: resolved.template as never,
        version: resolved.version as never,
        variables: { ...core.SAMPLE_EMAIL_VARIABLES },
        recipient: { email: "preview@example.test", name: "Preview User" },
        category: category as never,
        eventKey: String(template.template_key),
        preview: true,
      });
      expect(rendered.subject.length).toBeGreaterThan(0);
      expect(rendered.html).toContain("<!doctype html>");
      expect(rendered.html).toContain("prefers-color-scheme: dark");
      expect(rendered.text.length).toBeGreaterThan(0);
      expect(rendered.accessibility.passed, `${String(template.template_key)}: ${rendered.accessibility.issues.join("; ")}`).toBe(true);
      if (["marketing", "promo", "survey"].includes(String(resolved.template.category_key))) {
        expect(rendered.html.toLowerCase()).toContain("unsubscribe");
        expect(rendered.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
        expect(rendered.headers["List-Unsubscribe"]).toContain("/api/email/unsubscribe/");
      }
      checked.add(String(template.template_key));
    }
    expect(checked.size).toBeGreaterThanOrEqual(30);
    expect(checked.has("auth.otp")).toBe(true);
    expect(checked.has("billing.invoice_issued")).toBe(true);
  });

  it("emits typed events through the outbox with idempotency and delivers via a configured provider", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const user = await createOrgUser();
    const key = `billing.subscription_activated:${suffix()}`;
    const first = await core.emitEmailEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, idempotencyKey: key, variables: { plan_name: "Pro", billing_date: "29 Jan 2027" } });
    const dup = await core.emitEmailEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, idempotencyKey: key, variables: { plan_name: "Pro" } });
    expect(first.duplicate).toBe(false);
    expect(dup.duplicate).toBe(true);
    expect(dup.outboxId).toBe(first.outboxId);
    const outboxRows = await db.getStore().list<Record<string, unknown>>("email_outbox", { id: first.outboxId });
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0]?.status).toBe("pending");
    const result = await core.processEmailOutboxById(first.outboxId);
    expect(result.status).toBe("sent");
    expect(result.providerKey).toBe("mock_a");
    const messages = await db.getStore().list<Record<string, unknown>>("email_messages", { outbox_id: first.outboxId });
    expect(messages).toHaveLength(1);
    expect(messages[0]?.template_key).toBe("billing.subscription_activated");
    expect(messages[0]?.provider_key).toBe("mock_a");
    expect(messages[0]?.html_body_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(String(messages[0]?.plain_text_body ?? "").length).toBeGreaterThan(0);
    expect(String(messages[0]?.provider_message_id ?? "")).toContain("mock-");
  });

  it("enforces preferences: transactional always, marketing opt-in, optional opt-out", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const user = await createOrgUser({ marketing: false, lifecycle: false });
    const store = db.getStore();
    const defaults = await core.getUserEmailPreferences(user.userId);
    expect(defaults.transactional).toBe(true);
    expect(defaults.security).toBe(true);
    expect(defaults.marketing).toBe(false);
    const marketingBlocked = await sendEvent("marketing.newsletter", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { newsletter_title: "Hello" } });
    expect(marketingBlocked.result.status).toBe("skipped");
    expect(marketingBlocked.result.skippedReason).toBe("skipped_by_preference");
    const onboardingBlocked = await sendEvent("onboarding.welcome", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email });
    expect(onboardingBlocked.result.status).toBe("skipped");
    expect(onboardingBlocked.result.skippedReason).toBe("skipped_by_preference");
    await core.updateUserEmailPreferences({ userId: user.userId, patch: { marketing: true } });
    const marketingSent = await sendEvent("marketing.newsletter", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { newsletter_title: "Hello" } });
    expect(marketingSent.result.status).toBe("sent");
    const critical = await sendEvent("billing.payment_succeeded", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { plan_name: "Pro", amount_paid: "INR 10.00" } });
    expect(critical.result.status).toBe("sent");
    const authCategory = await store.getOne<Record<string, unknown>>("email_categories", { category_key: "auth" });
    const pref = await core.checkEmailPreference({ userId: user.userId, category: authCategory as never, eventKey: "auth.otp" });
    expect(pref.allowed).toBe(true);
    expect(pref.preferenceKey).toBeNull();
  });

  it("enforces suppressions: hard bounce blocks transactional, complaint blocks optional but allows transactional, soft expiry respected", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const user = await createOrgUser({ marketing: true });
    const store = db.getStore();
    const first = await sendEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { plan_name: "Pro" } });
    const message = await store.getOne<Record<string, unknown>>("email_messages", { outbox_id: first.outboxId });
    expect(message).toBeTruthy();
    const bounce = await core.recordEmailEvent({ providerKey: "test", providerEventId: `bounce-${suffix()}`, messageId: String(message!.id), eventType: "bounced", bounceType: "hard", bounceReason: "mailbox does not exist" });
    expect(bounce.recorded).toBe(true);
    const blockAuth = await sendEvent("auth.otp", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { code: "ABC123", expires_at: "10m" } });
    expect(blockAuth.result.status).toBe("skipped");
    expect(blockAuth.result.skippedReason).toBe("skipped_by_suppression");
    const complaintEmail = `complaint-${suffix()}@example.test`;
    const second = await sendEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: complaintEmail, variables: { plan_name: "Pro" } });
    const secondMessage = await store.getOne<Record<string, unknown>>("email_messages", { outbox_id: second.outboxId });
    await core.recordEmailEvent({ providerKey: "test", providerEventId: `complaint-${suffix()}`, messageId: String(secondMessage!.id), eventType: "complained" });
    const blockedMarketing = await sendEvent("marketing.newsletter", { orgId: user.orgId, userId: user.userId, recipientOverride: complaintEmail, variables: { newsletter_title: "Hello" } });
    expect(blockedMarketing.result.status).toBe("skipped");
    const allowedBilling = await sendEvent("billing.payment_succeeded", { orgId: user.orgId, userId: user.userId, recipientOverride: complaintEmail, variables: { plan_name: "Pro", amount_paid: "INR 10.00" } });
    expect(allowedBilling.result.status).toBe("sent");
    await store.insertRow("email_suppressions", { email: "soft@example.test", reason: "bounced_hard", added_at: new Date(Date.now() - 3600_000).toISOString(), expires_at: new Date(Date.now() - 60_000).toISOString(), notes: "expired soft bounce" });
    const category = await store.getOne<Record<string, unknown>>("email_categories", { category_key: "auth" });
    const soft = await core.checkEmailSuppression({ email: "soft@example.test", category: category as never, eventKey: "auth.otp" });
    expect(soft.suppressed).toBe(false);
  });

  it("enforces per-category rate limits and dedup windows", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const store = db.getStore();
    const user = await createOrgUser({ lifecycle: true });
    const billing = await store.getOne<Record<string, unknown>>("email_categories", { category_key: "billing" });
    await store.updateRows("email_categories", { id: billing!.id }, { rate_limit_per_user_hour: 1 });
    try {
      const first = await sendEvent("billing.payment_succeeded", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { plan_name: "Pro", amount_paid: "INR 1.00" } });
      expect(first.result.status).toBe("sent");
      const second = await sendEvent("billing.refund_processed", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { invoice_number: "A/1", refund_amount: "INR 1.00" } });
      expect(second.result.status).toBe("skipped");
      expect(second.result.skippedReason).toBe("skipped_by_rate_limit");
    } finally {
      await store.updateRows("email_categories", { id: billing!.id }, { rate_limit_per_user_hour: 20 });
    }
    const onboarding = await store.getOne<Record<string, unknown>>("email_categories", { category_key: "onboarding" });
    await store.updateRows("email_categories", { id: onboarding!.id }, { dedup_window_seconds: 3600 });
    try {
      const recipient = `dedup-${suffix()}@example.test`;
      const first = await sendEvent("onboarding.welcome", { recipientOverride: recipient });
      expect(first.result.status).toBe("sent");
      const second = await sendEvent("onboarding.welcome", { recipientOverride: recipient });
      expect(second.result.status).toBe("skipped");
      expect(second.result.skippedReason).toBe("skipped_by_dedup");
    } finally {
      await store.updateRows("email_categories", { id: onboarding!.id }, { dedup_window_seconds: 86400 });
    }
  });

  it("routes providers, checks health, fails over on transient 5xx, skips down providers and stops on permanent 4xx", async () => {
    await configureProviders([
      { key: "mock_fail", isDefault: true, metadata: { adapter: "mock", mockFail: true, mockFailStatus: 503 } },
      { key: "mock_ok" },
    ]);
    const user = await createOrgUser();
    const first = await sendEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { plan_name: "Pro" } });
    expect(first.result.status).toBe("sent");
    expect(first.result.providerKey).toBe("mock_ok");
    const store = db.getStore();
    const events = await store.list<Record<string, unknown>>("email_provider_health_events", { event_type: "send" }, { orderBy: "created_at", ascending: false, limit: 10 });
    expect(events.some((event) => event.provider_key === "mock_fail" && event.success === false)).toBe(true);
    expect(events.some((event) => event.provider_key === "mock_ok" && event.success === true)).toBe(true);
    const health = await core.runEmailProviderHealthCheck("mock_fail");
    expect(health.success).toBe(false);
    expect(health.provider.health_status).toBe("degraded");

    await configureProviders([
      { key: "mock_down", isDefault: true, health: "down" },
      { key: "mock_ok" },
    ]);
    const second = await sendEvent("billing.payment_succeeded", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { plan_name: "Pro", amount_paid: "INR 2.00" } });
    expect(second.result.status).toBe("sent");
    expect(second.result.providerKey).toBe("mock_ok");

    await configureProviders([
      { key: "mock_bad", isDefault: true, metadata: { adapter: "mock", mockFailStatus: 422, mockErrorCode: "INVALID_RECIPIENT" } },
      { key: "mock_ok_secondary" },
    ]);
    const third = await sendEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: `invalid-${suffix()}@example.test`, variables: { plan_name: "Pro" } });
    expect(third.result.status).toBe("dead");
    expect(third.result.providerKey).toBe("mock_bad");
    const messages = await store.list<Record<string, unknown>>("email_messages", { outbox_id: third.outboxId });
    expect(messages[0]?.status).toBe("bounced");
    expect(messages[0]?.bounce_type).toBe("hard");
    const secondaryEvents = await store.list<Record<string, unknown>>("email_provider_health_events", { provider_key: "mock_ok_secondary", success: true, event_type: "send" });
    expect(secondaryEvents).toHaveLength(0);
  });

  it("runs admin template lifecycle API: create draft -> preview -> test send -> approve -> live", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const key = `test.custom_${suffix()}`;
    const createRes = await templatesRoute.POST(new Request("http://localhost/api/admin/email/templates", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        templateKey: key,
        categoryKey: "service",
        name: "Admin lifecycle test",
        subjectLine: "Hello {{recipient_name}} — {{project_name}}",
        preheaderText: "Project update",
        htmlBody: "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"color-scheme\" content=\"light dark\"><title>Update</title><style>@media (prefers-color-scheme: dark){body{background:#111;color:#fff}} @media only screen and (max-width:620px){table{width:100%!important}}</style></head><body style=\"font-family:Arial,sans-serif;max-width:600px;margin:0 auto\"><h1>Hello {{recipient_name}}</h1><p>Project {{project_name}} is ready.</p></body></html>",
        plainTextBody: "Hello {{recipient_name}}, project {{project_name}} is ready.",
      }),
    }));
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: { template: { id: string }; version: { id: string } } };
    const templateId = created.data.template.id;
    const versionId = created.data.version.id;
    const previewRes = await templatePreviewRoute.POST(new Request("http://localhost/api/admin/email/templates/x/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId, variables: { project_name: "Nova" } }) }), ctx({ id: templateId }));
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as { data: { subject: string; html: string; text: string; accessibility: { passed: boolean } } };
    expect(preview.data.subject).toContain("Nova");
    expect(preview.data.html).toContain("<h1>Hello");
    expect(preview.data.text).toContain("Nova");
    expect(preview.data.accessibility.passed).toBe(true);
    const confirmRes = await templateTestRoute.POST(new Request("http://localhost/api/admin/email/templates/x/test-send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: "admin@example.test", versionId, confirm: false }) }), ctx({ id: templateId }));
    expect(confirmRes.status).toBe(400);
    const testRes = await templateTestRoute.POST(new Request("http://localhost/api/admin/email/templates/x/test-send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: "admin@example.test", versionId, confirm: true, variables: { project_name: "Nova" } }) }), ctx({ id: templateId }));
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as { data: { result: { status: string; providerKey?: string } } };
    expect(testJson.data.result.status).toBe("sent");
    expect(testJson.data.result.providerKey).toBe("mock_a");
    const approveRes = await templateApproveRoute.POST(new Request("http://localhost/api/admin/email/templates/x/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId }) }), ctx({ id: templateId }));
    expect(approveRes.status).toBe(200);
    const live = await sendEvent(key, { recipientOverride: "live@example.test", variables: { project_name: "Live" } });
    expect(live.result.status).toBe("sent");
    const metaRes = await templateDetailRoute.PUT(new Request("http://localhost/api/admin/email/templates/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ description: "Updated description" }) }), ctx({ id: templateId }));
    expect(metaRes.status).toBe(200);
  });

  it("routes legacy OTP and invoice delivery through the compatibility shim into the outbox", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const otp = await billingEmail.deliverBillingVerificationEmail({ to: `otp-${suffix()}@example.test`, code: "7K9M2Q", expiresAt: new Date(Date.now() + 600_000).toISOString() });
    expect(otp.delivered).toBe(true);
    const store = db.getStore();
    const otpMessages = await store.list<Record<string, unknown>>("email_messages", { template_key: "auth.otp" }, { orderBy: "created_at", ascending: false, limit: 1 });
    expect(otpMessages).toHaveLength(1);
    expect(otpMessages[0]?.category_key).toBe("auth");
    const invoiceId = `inv-${suffix()}`;
    await billingEmail.deliverInvoiceEmail({
      invoice: {
        id: invoiceId,
        org_id: "email-legacy-org",
        buyer_email: `invoice-${suffix()}@example.test`,
        buyer_name: "Buyer",
        buyer_contact_name: "Buyer",
        invoice_number: "ABD/2026-27/0001",
        issued_at: new Date().toISOString(),
        total_amount: 2499,
        status: "issued",
        seller_name: "ABHIBHIDEVELOPER Studio",
        seller_email: "support@abhibhideveloper.tech",
      } as never,
      settings: { legal_name: "ABHIBHIDEVELOPER Studio", address_line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", postal_code: "560001", support_email: "support@abhibhideveloper.tech" } as never,
      downloadUrl: "http://localhost:3000/api/invoices/x/pdf",
    });
    await billingEmail.deliverInvoiceEmail({ invoice: { id: invoiceId, org_id: "email-legacy-org", buyer_email: "invoice@example.test", invoice_number: "ABD/2026-27/0001", issued_at: new Date().toISOString(), total_amount: 2499, status: "issued", seller_name: "ABHIBHIDEVELELOPER" } as never });
    const invoiceMessages = await store.list<Record<string, unknown>>("email_messages", { template_key: "billing.invoice_issued" }, { orderBy: "created_at", ascending: false, limit: 5 });
    expect(invoiceMessages.length).toBeGreaterThanOrEqual(1);
    expect(String(invoiceMessages[0]?.subject ?? "")).toContain("Invoice ABD/2026-27/0001");
    const invoiceOutbox = await store.list<Record<string, unknown>>("email_outbox", { event_key: "billing.invoice_issued" });
    expect(invoiceOutbox.filter((row) => JSON.stringify(row.payload ?? {}).includes(invoiceId))).toHaveLength(1);
  });

  it("runs daily subscription lifecycle scan with idempotent deduplication", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const now = new Date();
    const periodEnd = new Date(now.getTime() + 3 * 86_400_000).toISOString();
    const user = await createOrgUser({ plan: "pro", planStatus: "active", periodEnd });
    const first = await lifecycle.runSubscriptionLifecycleScan({ now });
    expect(first.errors).toEqual([]);
    const store = db.getStore();
    const rows = await store.list<Record<string, unknown>>("email_outbox", { event_key: "billing.subscription_expiring", org_id: user.orgId });
    expect(rows).toHaveLength(1);
    expect(String(rows[0]?.idempotency_key)).toContain(":3:");
    const second = await lifecycle.runSubscriptionLifecycleScan({ now });
    expect(second.emitted.some((entry) => entry.duplicate && entry.outboxId === rows[0]?.id)).toBe(true);
    const rowsAfter = await store.list<Record<string, unknown>>("email_outbox", { event_key: "billing.subscription_expiring", org_id: user.orgId });
    expect(rowsAfter).toHaveLength(1);
    const processed = await core.processEmailOutboxById(String(rows[0]!.id));
    expect(processed.status).toBe("sent");
  });

  it("executes automation rules with WAIT/IF/SEND_TEMPLATE, scheduler resume and dry-run test", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const store = db.getStore();
    const user = await createOrgUser();
    const ruleKey = `cancel-survey-${suffix()}`;
    const rule = await store.insertRow("email_automation_rules", {
      rule_key: ruleKey,
      display_name: "Cancel -> wait 1 day -> survey",
      description: "test rule",
      trigger_event_key: "billing.subscription_cancelled",
      conditions: { cancelled: true },
      actions: [
        { type: "IF", condition: { cancelled: true }, then: [{ type: "WAIT", days: 1 }], else: [{ type: "STOP" }] },
        { type: "SEND_TEMPLATE", templateKey: "survey.cancellation_feedback", variables: { feature_name: "Workspace" } },
      ],
      is_enabled: true,
      test_mode: false,
      created_by: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    // Linear WAIT must be top-level for resumable runs.
    await store.updateRows("email_automation_rules", { id: rule.id }, { actions: [{ type: "WAIT", days: 1 }, { type: "IF", condition: { cancelled: true }, then: [{ type: "SEND_TEMPLATE", templateKey: "survey.cancellation_feedback", variables: { feature_name: "Workspace" } }], else: [{ type: "STOP" }] }] });
    const emitted = await core.emitEmailEvent("billing.subscription_cancelled", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, idempotencyKey: `cancel-${suffix()}`, variables: { cancelled: true, plan_name: "Pro" } });
    expect(emitted.duplicate).toBe(false);
    const runs = await store.list<Record<string, unknown>>("email_automation_runs", { rule_id: rule.id });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("waiting");
    expect(Date.parse(String(runs[0]?.next_action_at ?? 0))).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const surveyBefore = await store.list<Record<string, unknown>>("email_outbox", { event_key: "survey.cancellation_feedback" });
    expect(surveyBefore.filter((row) => String(row.user_id) === user.userId)).toHaveLength(0);
    const resumed = await core.processWaitingAutomationRuns({ now: new Date(Date.now() + 2 * 86_400_000), emitTemplate: async (eventKey, payload) => ({ outboxId: (await core.emitEmailEvent(eventKey, { ...(payload as Record<string, unknown>), skipAutomation: true })).outboxId }) });
    expect(resumed.completed).toBeGreaterThanOrEqual(1);
    const completedRun = await store.getOne<Record<string, unknown>>("email_automation_runs", { id: runs[0]!.id });
    expect(completedRun?.status).toBe("completed");
    const surveyRows = await store.list<Record<string, unknown>>("email_outbox", { event_key: "survey.cancellation_feedback", user_id: user.userId });
    expect(surveyRows.length).toBeGreaterThanOrEqual(1);
    const simulated = automation.simulateAutomationRule({ actions: [{ type: "IF", condition: { plan: "pro" }, then: [{ type: "SEND_TEMPLATE", templateKey: "survey.nps" }], else: [{ type: "STOP" }] }, { type: "STOP" }, { type: "SEND_TEMPLATE", templateKey: "marketing.promotion" }] }, { plan: "pro" });
    expect(simulated.matchedActions.map((action) => action.templateKey)).toEqual(["survey.nps"]);
    expect(simulated.stopped).toBe(true);
    expect(automation.evaluateCondition({ and: [{ plan: "pro" }, { field: "credits", op: "gt", value: 100 }] }, { plan: "pro", credits: 150 })).toBe(true);
  });

  it("supports signed open/click tracking, one-click unsubscribe and suppression without IP/UA PII", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const store = db.getStore();
    const marketing = await store.getOne<Record<string, unknown>>("email_categories", { category_key: "marketing" });
    await store.updateRows("email_categories", { id: marketing!.id }, { open_tracking: true, click_tracking: true });
    try {
      const user = await createOrgUser({ marketing: true });
      const sent = await sendEvent("marketing.newsletter", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { newsletter_title: "Track me", cta_url: "https://example.test/promo" } });
      expect(sent.result.status).toBe("sent");
      const message = await store.getOne<Record<string, unknown>>("email_messages", { outbox_id: sent.outboxId });
      expect(message).toBeTruthy();
      const openToken = core.createTrackingToken(String(message!.id), "open");
      expect(openToken).toBeTruthy();
      const openRes = await openRoute.GET(new Request(`http://localhost/api/email/track/open/${String(message!.id)}?token=${encodeURIComponent(openToken!)}`), ctx({ messageId: String(message!.id) }));
      expect(openRes.status).toBe(200);
      expect(openRes.headers.get("content-type")).toBe("image/gif");
      const badOpen = await openRoute.GET(new Request(`http://localhost/api/email/track/open/${String(message!.id)}?token=tampered`), ctx({ messageId: String(message!.id) }));
      expect(badOpen.status).toBe(401);
      const clickToken = core.createTrackingToken(String(message!.id), "click");
      const clickRes = await clickRoute.GET(new Request(`http://localhost/api/email/track/click/${String(message!.id)}?token=${encodeURIComponent(clickToken!)}&url=${encodeURIComponent("https://example.test/landing")}`), ctx({ messageId: String(message!.id) }));
      expect(clickRes.status).toBe(302);
      expect(clickRes.headers.get("location")).toBe("https://example.test/landing");
      const badScheme = await clickRoute.GET(new Request(`http://localhost/api/email/track/click/${String(message!.id)}?token=${encodeURIComponent(clickToken!)}&url=${encodeURIComponent("javascript:alert(1)")}`), ctx({ messageId: String(message!.id) }));
      expect(badScheme.status).toBe(400);
      const events = await store.list<Record<string, unknown>>("email_events", { message_id: message!.id });
      expect(events.some((event) => event.event_type === "opened")).toBe(true);
      expect(events.some((event) => event.event_type === "clicked")).toBe(true);
      expect(JSON.stringify(events)).not.toMatch(/user-agent|203\.0\.113/i);

      const token = core.createUnsubscribeToken({ userId: user.userId, email: user.email, orgId: user.orgId });
      expect(token).toBeTruthy();
      const tampered = await unsubscribeRoute.POST(new Request("http://localhost/api/email/unsubscribe/bad.token", { method: "POST" }), ctx({ token: "bad.token" }));
      expect(tampered.status).toBe(401);
      const unsub = await unsubscribeRoute.POST(new Request(`http://localhost/api/email/unsubscribe/${token}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: "List-Unsubscribe=One-Click" }), ctx({ token: token! }));
      expect(unsub.status).toBe(200);
      const prefs = await core.getUserEmailPreferences(user.userId);
      expect(prefs.marketing).toBe(false);
      expect(prefs.unsubscribed_all_at).toBeTruthy();
      const suppressed = await store.list<Record<string, unknown>>("email_suppressions", { email: user.email.toLowerCase(), reason: "unsubscribed" });
      expect(suppressed.length).toBeGreaterThanOrEqual(1);
      const blocked = await sendEvent("marketing.newsletter", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { newsletter_title: "Again" } });
      expect(blocked.result.status).toBe("skipped");
      const transactional = await sendEvent("auth.otp", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, variables: { code: "XYZ789", expires_at: "10m" } });
      expect(transactional.result.status).toBe("sent");
    } finally {
      await store.updateRows("email_categories", { id: marketing!.id }, { open_tracking: false, click_tracking: false });
    }
  });

  it("verifies provider webhook signatures, enforces idempotency and updates delivery/bounce/complaint state", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const store = db.getStore();
    const user = await createOrgUser({ marketing: true });
    const recipientA = `hook-${suffix()}@example.test`;
    await sendEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: recipientA, variables: { plan_name: "Pro" } });
    const msgA = await store.getOne<Record<string, unknown>>("email_messages", { recipient_email: recipientA });
    expect(msgA).toBeTruthy();
    const providerMessageId = String(msgA!.provider_message_id);
    const nowSec = Math.floor(Date.now() / 1000);
    const resendBody = JSON.stringify({ type: "email.delivered", created_at: new Date().toISOString(), data: { email_id: providerMessageId, to: [recipientA] } });
    const svixId = `evt-${suffix()}`;
    const headers = svixHeaders(svixId, String(nowSec), resendBody, SECRETS.RESEND_WEBHOOK_SECRET);
    const bad = await resendWebhook.POST(new Request("http://localhost/api/webhooks/resend", { method: "POST", headers: { "content-type": "application/json", "svix-id": "x", "svix-timestamp": String(nowSec), "svix-signature": "v1,bad" }, body: resendBody }));
    expect(bad.status).toBe(401);
    const delivered = await resendWebhook.POST(new Request("http://localhost/api/webhooks/resend", { method: "POST", headers: Object.fromEntries(headers.entries()), body: resendBody }));
    expect(delivered.status).toBe(200);
    const deliveredJson = (await delivered.json()) as { data: { processed: number; duplicates: number } };
    expect(deliveredJson.data.processed).toBe(1);
    const duplicate = await resendWebhook.POST(new Request("http://localhost/api/webhooks/resend", { method: "POST", headers: Object.fromEntries(headers.entries()), body: resendBody }));
    expect(duplicate.status).toBe(200);
    expect(((await duplicate.json()) as { data: { duplicates: number } }).data.duplicates).toBe(1);
    const eventRows = await store.list<Record<string, unknown>>("email_events", { provider_key: "resend", provider_event_id: svixId });
    expect(eventRows).toHaveLength(1);
    expect((await store.getOne<Record<string, unknown>>("email_messages", { id: msgA!.id }))?.status).toBe("delivered");

    const bounceBody = JSON.stringify({ type: "email.bounced", created_at: new Date().toISOString(), data: { email_id: providerMessageId, bounce: { type: "permanent", message: "Mailbox unavailable" } } });
    const bounceId = `evt-${suffix()}`;
    const bounceRes = await resendWebhook.POST(new Request("http://localhost/api/webhooks/resend", { method: "POST", headers: Object.fromEntries(svixHeaders(bounceId, String(nowSec), bounceBody, SECRETS.RESEND_WEBHOOK_SECRET).entries()), body: bounceBody }));
    expect(bounceRes.status).toBe(200);
    expect((await store.getOne<Record<string, unknown>>("email_messages", { id: msgA!.id }))?.status).toBe("bounced");
    expect((await store.list<Record<string, unknown>>("email_suppressions", { email: recipientA, reason: "bounced_hard" })).length).toBeGreaterThanOrEqual(1);
    const authBlocked = await sendEvent("auth.otp", { orgId: user.orgId, userId: user.userId, recipientOverride: recipientA, variables: { code: "HARDBN", expires_at: "10m" } });
    expect(authBlocked.result.status).toBe("skipped");

    const recipientB = `complaint-${suffix()}@example.test`;
    await sendEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: recipientB, variables: { plan_name: "Pro" } });
    const msgB = await store.getOne<Record<string, unknown>>("email_messages", { recipient_email: recipientB });
    const postmarkBody = JSON.stringify({ ID: `pm-${suffix()}`, RecordType: "SpamComplaint", MessageID: String(msgB!.provider_message_id), Recipient: recipientB, ReceivedAt: new Date().toISOString() });
    const badPm = await postmarkWebhook.POST(new Request("http://localhost/api/webhooks/postmark", { method: "POST", headers: { "content-type": "application/json", "x-postmark-webhook-token": "wrong" }, body: postmarkBody }));
    expect(badPm.status).toBe(401);
    const pmRes = await postmarkWebhook.POST(new Request("http://localhost/api/webhooks/postmark", { method: "POST", headers: { "content-type": "application/json", "x-postmark-webhook-token": SECRETS.POSTMARK_WEBHOOK_SECRET }, body: postmarkBody }));
    expect(pmRes.status).toBe(200);
    expect((await store.list<Record<string, unknown>>("email_suppressions", { email: recipientB, reason: "complained" })).length).toBeGreaterThanOrEqual(1);
    const marketingBlocked = await sendEvent("marketing.newsletter", { orgId: user.orgId, userId: user.userId, recipientOverride: recipientB, variables: { newsletter_title: "Hi" } });
    expect(marketingBlocked.result.status).toBe("skipped");
    const billingAllowed = await sendEvent("billing.payment_succeeded", { orgId: user.orgId, userId: user.userId, recipientOverride: recipientB, variables: { plan_name: "Pro", amount_paid: "INR 1.00" } });
    expect(billingAllowed.result.status).toBe("sent");

    const config = await createOrgUser();
    const recipientC = `sg-${suffix()}@example.test`;
    await sendEvent("billing.subscription_activated", { orgId: config.orgId, userId: config.userId, recipientOverride: recipientC, variables: { plan_name: "Pro" } });
    const msgC = await store.getOne<Record<string, unknown>>("email_messages", { recipient_email: recipientC });
    const sgBody = JSON.stringify([{ event: "delivered", email: recipientC, sg_event_id: `sg-${suffix()}`, sg_message_id: `${String(msgC!.provider_message_id)}.filterdrecv-p3`, timestamp: nowSec }]);
    const sgTimestamp = String(nowSec);
    const sgSig = createHmac("sha256", SECRETS.SENDGRID_WEBHOOK_SECRET).update(`${sgTimestamp}${sgBody}`).digest("hex");
    const badSg = await sendgridWebhook.POST(new Request("http://localhost/api/webhooks/sendgrid", { method: "POST", headers: { "content-type": "application/json", "x-twilio-email-event-webhook-timestamp": sgTimestamp, "x-twilio-email-event-webhook-signature": "deadbeef" }, body: sgBody }));
    expect(badSg.status).toBe(401);
    const sgRes = await sendgridWebhook.POST(new Request("http://localhost/api/webhooks/sendgrid", { method: "POST", headers: { "content-type": "application/json", "x-twilio-email-event-webhook-timestamp": sgTimestamp, "x-twilio-email-event-webhook-signature": sgSig }, body: sgBody }));
    expect(sgRes.status).toBe(200);
    expect((await store.getOne<Record<string, unknown>>("email_messages", { id: msgC!.id }))?.status).toBe("delivered");

    const recipientD = `ses-${suffix()}@example.test`;
    await sendEvent("billing.subscription_activated", { orgId: config.orgId, userId: config.userId, recipientOverride: recipientD, variables: { plan_name: "Pro" } });
    const msgD = await store.getOne<Record<string, unknown>>("email_messages", { recipient_email: recipientD });
    const sesBody = JSON.stringify({ notificationType: "Delivery", mail: { messageId: String(msgD!.provider_message_id), timestamp: new Date().toISOString() }, delivery: { recipients: [recipientD] } });
    const sesSig = createHmac("sha256", SECRETS.AWS_SES_WEBHOOK_SECRET).update(sesBody).digest("hex");
    const badSes = await sesWebhook.POST(new Request("http://localhost/api/webhooks/ses", { method: "POST", headers: { "content-type": "application/json", "x-ses-signature": "bad" }, body: sesBody }));
    expect(badSes.status).toBe(401);
    const sesRes = await sesWebhook.POST(new Request("http://localhost/api/webhooks/ses", { method: "POST", headers: { "content-type": "application/json", "x-ses-signature": sesSig }, body: sesBody }));
    expect(sesRes.status).toBe(200);
    expect((await store.getOne<Record<string, unknown>>("email_messages", { id: msgD!.id }))?.status).toBe("delivered");
  });

  it("enforces internal event auth, privacy export scoping, admin provider secret hiding, analytics rollup and cron auth", async () => {
    const noAuth = await eventsRoute.POST(new Request("http://localhost/api/email/events", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerKey: "resend", providerEventId: "x", eventType: "delivered" }) }));
    expect(noAuth.status).toBe(401);
    const withAuth = await eventsRoute.POST(new Request("http://localhost/api/email/events", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${SECRETS.EMAIL_INTERNAL_SECRET}` }, body: JSON.stringify({ providerKey: "resend", providerEventId: `internal-${suffix()}`, eventType: "deferred" }) }));
    expect(withAuth.status).toBe(200);
    const providersRes = await providersRoute.GET();
    expect(providersRes.status).toBe(200);
    const providersText = JSON.stringify(await providersRes.json());
    expect(providersText).not.toContain(SECRETS.RESEND_API_KEY);
    expect(providersText).toContain("apiKeyConfigured");
    const analyticsRes = await analyticsRoute.GET(new Request("http://localhost/api/admin/email/analytics"));
    expect(analyticsRes.status).toBe(200);
    const analyticsJson = (await analyticsRes.json()) as { data: { totals: { sent: number }; byProvider: unknown[]; rates: { deliverabilityScore: number } } };
    expect(analyticsJson.data.totals.sent).toBeGreaterThan(0);
    expect(analyticsJson.data.rates.deliverabilityScore).toBeGreaterThanOrEqual(0);
    expect(analyticsJson.data.byProvider.length).toBeGreaterThan(0);
    const rollup = await analytics.rollupDaily();
    expect(Array.isArray(rollup)).toBe(true);
    const logs = await service.listEmailLogsAdmin({ limit: 20 });
    expect(JSON.stringify(logs)).not.toContain("@example.test");
    expect(JSON.stringify(logs)).not.toContain(SECRETS.RESEND_API_KEY);
    const cronNoAuth = await outboxCron.POST(new Request("http://localhost/api/cron/email-outbox-consumer", { method: "POST" }));
    expect(cronNoAuth.status).toBe(401);
    const cronOk = await outboxCron.POST(new Request("http://localhost/api/cron/email-outbox-consumer", { method: "POST", headers: { authorization: `Bearer ${SECRETS.CRON_SECRET}` } }));
    expect(cronOk.status).toBe(200);
    const demoAuth = await authModule.getAuthContext();
    const prefsGet = await preferencesRoute.GET();
    expect(prefsGet.status).toBe(200);
    expect(demoAuth.isDemo).toBe(true);
    const prefsPut = await preferencesRoute.PUT(new Request("http://localhost/api/email/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ marketing: false, lifecycle: true, product_updates: false, billing_reminders: true, usage_digests: true, surveys: true, digest_frequency: "daily" }) }));
    expect(prefsPut.status).toBe(200);
    const updatedPrefs = (await prefsPut.json()) as { data: { preferences: { marketing: boolean; transactional: boolean; security: boolean; digest_frequency: string } } };
    expect(updatedPrefs.data.preferences.marketing).toBe(false);
    expect(updatedPrefs.data.preferences.transactional).toBe(true);
    expect(updatedPrefs.data.preferences.digest_frequency).toBe("daily");
  });

  it("bridges Phase 36 notification email preference into the email event bus", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const user = await createOrgUser();
    await activity.setNotificationPreference(user.orgId, user.userId, "security", "email", true);
    const notification = await activity.notify({ orgId: user.orgId, userId: user.userId, type: "security", title: "Security notice", body: "A new sign-in was detected." });
    const store = db.getStore();
    let outbox: Record<string, unknown> | null = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      outbox = await store.getOne<Record<string, unknown>>("email_outbox", { idempotency_key: `notification:${notification.id}` });
      if (outbox) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(outbox).toBeTruthy();
    expect(outbox?.event_key).toBe("system.notification");
    const processed = await core.processEmailOutboxById(String(outbox!.id));
    expect(processed.status).toBe("sent");
    const message = await store.getOne<Record<string, unknown>>("email_messages", { outbox_id: outbox!.id });
    expect(message?.template_key).toBe("system.notification");
  });

  it("generates DKIM/SPF/DMARC records, verifies DNS via polling and blocks unverified sender domains", async () => {
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const domain = `mail-${suffix()}.example.test`;
    const created = await core.createSenderDomain({ domain, providerKey: "resend" });
    expect(created.verificationStatus).toBe("pending");
    expect(JSON.stringify(created)).not.toContain("private_key_pem");
    expect(Array.isArray(created.dnsRecords)).toBe(true);
    expect((created.dnsRecords as Array<Record<string, unknown>>).length).toBe(3);
    const fullResolver = async (host: string): Promise<string[][]> => {
      if (host.includes("_domainkey")) return [["v=DKIM1; k=rsa; p=TESTKEY"]];
      if (host.startsWith("_dmarc.")) return [["v=DMARC1; p=quarantine"]];
      return [["v=spf1 include:example.test ~all"]];
    };
    const verified = await core.verifySenderDomain({ domainId: String(created.id), resolveTxtImpl: fullResolver });
    expect(verified.verificationStatus).toBe("fully_verified");
    expect(verified.dkimVerified).toBe(true);
    expect(verified.spfVerified).toBe(true);
    expect(verified.dmarcVerified).toBe(true);
    const partial = await core.verifySenderDomain({ domainId: String(created.id), resolveTxtImpl: async (host: string) => (host.includes("_domainkey") ? [["v=DKIM1; k=rsa; p=TESTKEY"]] : []) });
    expect(partial.verificationStatus).toBe("dkim_verified");
    const store = db.getStore();
    const serviceCategory = await store.getOne<Record<string, unknown>>("email_categories", { category_key: "service" });
    const originalFrom = String(serviceCategory?.from_email ?? "notifications@abhibhideveloper.tech");
    await store.updateRows("email_categories", { id: serviceCategory!.id }, { from_email: `noreply@${domain}` });
    try {
      const blocked = await sendEvent("service.deployment_live", { recipientOverride: `unverified-${suffix()}@example.test`, variables: { project_name: "Nova", deployment_url: "https://nova.example.test" } });
      expect(blocked.result.status).toBe("dead");
      expect(blocked.result.skippedReason).toContain("sender_domain_unverified");
      const message = await store.getOne<Record<string, unknown>>("email_messages", { outbox_id: blocked.outboxId });
      expect(message?.provider_key).toBe("blocked");
      expect(message?.status).toBe("failed");
    } finally {
      await store.updateRows("email_categories", { id: serviceCategory!.id }, { from_email: originalFrom });
    }
  });

  it("retries transient failures with backoff, moves exhausted jobs to DLQ and retries with an audited admin reason", async () => {
    await configureProviders([{ key: "mock_fail", metadata: { adapter: "mock", mockFail: true, mockFailStatus: 503 } }]);
    const store = db.getStore();
    const failProvider = await store.getOne<Record<string, unknown>>("email_providers", { provider_key: "mock_fail" });
    await store.updateRows("email_providers", { id: failProvider!.id }, { max_retries: 2 });
    const user = await createOrgUser();
    const emitted = await core.emitEmailEvent("billing.subscription_activated", { orgId: user.orgId, userId: user.userId, recipientOverride: user.email, idempotencyKey: `retry-${suffix()}`, variables: { plan_name: "Pro" } });
    const first = await core.processEmailOutboxById(emitted.outboxId);
    expect(first.status).toBe("pending");
    const afterFirst = await store.getOne<Record<string, unknown>>("email_outbox", { id: emitted.outboxId });
    expect(afterFirst?.status).toBe("pending");
    expect(Number(afterFirst?.attempts)).toBe(1);
    expect(Date.parse(String(afterFirst?.scheduled_at ?? 0))).toBeGreaterThan(Date.now());
    const second = await core.processEmailOutbox({ outboxId: emitted.outboxId });
    expect(second.results[0]?.status).toBe("dead");
    const dead = await store.getOne<Record<string, unknown>>("email_outbox", { id: emitted.outboxId });
    expect(dead?.status).toBe("dead");
    expect(Number(dead?.attempts)).toBe(2);
    const alerts = await store.list<Record<string, unknown>>("notifications", { type: "email_dlq_exhausted" });
    expect(alerts.some((row) => String(JSON.stringify(row.metadata ?? {})).includes(emitted.outboxId))).toBe(true);
    const demoAuth = await authModule.getAuthContext();
    await expect(service.retryDlqItemAdmin({ auth: demoAuth, outboxId: emitted.outboxId, reason: "", processNow: true })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await configureProviders([{ key: "mock_a", isDefault: true }]);
    const retried = await service.retryDlqItemAdmin({ auth: demoAuth, outboxId: emitted.outboxId, reason: "Provider recovered after incident", processNow: true });
    expect((retried.result as Record<string, unknown> | null)?.status).toBe("sent");
    const auditRows = await store.list<Record<string, unknown>>("audit_logs", { action: "admin.email.dlq_retried" });
    expect(auditRows.some((row) => row.resource_id === emitted.outboxId && JSON.stringify(row.metadata ?? {}).includes("Provider recovered"))).toBe(true);
    const providerMissingReason = await service.updateEmailProviderAdmin({ auth: demoAuth, providerKey: "mock_a", reason: "", patch: { isEnabled: false } }).catch((error: unknown) => error);
    expect(providerMissingReason).toMatchObject({ code: "VALIDATION_ERROR" });
    const providerUpdated = await service.updateEmailProviderAdmin({ auth: demoAuth, providerKey: "mock_a", reason: "Rotate provider configuration", patch: { isEnabled: true, rateLimitPerDay: 50000 } });
    expect((providerUpdated.provider as Record<string, unknown>).rateLimitPerDay).toBe(50000);
    const providerAudit = await store.list<Record<string, unknown>>("audit_logs", { action: "admin.email.provider_updated" });
    expect(providerAudit.some((row) => JSON.stringify(row.metadata ?? {}).includes("Rotate provider configuration"))).toBe(true);
  });
});
