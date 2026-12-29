# Phases 53–60 — Enterprise Email Control Plane delivery, ledger and evidence

Additive delivery on top of the existing Phase 1–52 platform. Existing OTP and invoice email call sites keep their public signatures and now flow through the compatibility shim into `email_outbox` and the new event bus. No existing tables, templates, connectors or notification paths were removed.

## 1. Phase ledger

| Phase | Scope | Status | Evidence |
|---|---|---|---|
| 53 — Email core | 14 additive tables (`email_providers`, `email_provider_health_events`, `email_sender_domains`, `email_categories`, `email_templates`, `email_template_versions`, `email_outbox`, `email_messages`, `email_events`, `user_email_preferences`, `email_suppressions`, `email_automation_rules`, `email_automation_runs`, `email_analytics_daily`), durable outbox consumer, retries/backoff/DLQ, provider adapters (Resend, SendGrid, Postmark, SES, mock/webhook), compatibility shim | VERIFIED | `packages/email-core`, `packages/db/supabase/migrations/4730-4736`, `email-control-plane.test.ts` (outbox/idempotency, legacy OTP/invoice shim, failover, DLQ), worker endpoints |
| 54 — Premium templates + seed 30+ | `packages/email-templates` HTML/plain-text renderer, gradient header, inline CSS, responsive 600px container, dark-mode styles, accessible preheader/headings/footer, WCAG/deliverability checker, versioning + approval workflow, admin template registry/editor/preview/test-send | VERIFIED | 73 seed templates render in test; `TemplateCreateForm`/`TemplateEditor`; admin template lifecycle API test (create → preview → confirmed test send → approve → live) |
| 55 — Provider health & sender domains | Env presence only in admin views (no secret values), health checks + persisted health events, sender domain add + generated DKIM key pair/SPF/DMARC records + DNS polling + unverified-domain send block | VERIFIED (DNS/API paths unit/integration; live DNS/provider credentials require production keys) | `email-control-plane.test.ts` failover/health/secret-hiding tests, `/admin/email/providers`, `/admin/email/sender-domains`, cron route `email-domain-verify-poll` |
| 56 — Preferences, suppression, unsubscribe, compliance | `user_email_preferences`, dashboard `/dashboard/settings/email`, transactional/security locked on, marketing opt-in, suppression list, hard bounce blocks all, complaint/unsubscribe blocks non-critical, RFC 8058 `List-Unsubscribe`/`List-Unsubscribe-Post` one-click unsubscribe, GDPR tracking export | VERIFIED | preference/suppression/unsubscribe tests; `EmailPreferencesForm`; `/api/email/preferences`, `/api/email/unsubscribe/[token]`, `/api/email/privacy/export` |
| 57 — Webhooks, delivery events, analytics | Resend (Svix), SendGrid, Postmark, SES/SNS signature verification, normalized events, idempotent `email_events`, delivery/bounce/complaint/open/click handling, analytics daily rollups + deliverability dashboard | VERIFIED (real provider webhook payloads exercised with signed test requests) | webhook signature/idempotency/bounce/complaint test; `/api/webhooks/{resend,sendgrid,postmark,ses}`, `/admin/email/analytics/*`, cron `email-analytics-rollup` |
| 58 — Subscription lifecycle automation | Daily scan for trial ending 3d/1d, trial expired, renewals 7d/3d/1d, expired subscriptions, payment failed/past due, 80% quota warning, credits exhausted, credits expiring 3d; stable idempotency keys prevent duplicates | VERIFIED | lifecycle scan dedup test; `/api/cron/email-subscription-lifecycle`; `email-subscription-lifecycle` worker job |
| 59 — Automation rules engine | Admin CRUD rules, JSON conditions (`and`/`or`/`not`, field/operator/value, flat equality), actions `SEND_TEMPLATE`, `WAIT`, `IF`/`ELSE`, `STOP`, preference/rate-limit checks, dry-run test, waiting-run scheduler | VERIFIED | automation WAIT→IF→SEND_TEMPLATE resume test + dry-run simulation; `/admin/email/automation*`, `/api/cron/email-automation-scheduler` |
| 60 — Security hardening + E2E verification | Non-allowlisted admins 404, email permissions 403, tenant RLS ENABLE+FORCE policies, internal event auth, HMAC tracking/unsubscribe tokens, no PII in app logs/responses, audited reasons for provider/DLQ/queue changes, secret values never returned | VERIFIED | `email-control-plane-security.test.ts`; RLS/security-invariants/destructive-SQL gates; webhook 401 tests |

## 2. Migration and data contract

Additive mirrored migrations (identical in `packages/db/supabase/migrations` and `supabase/migrations`):

- `4730_email_providers_domains.sql`
- `4731_email_categories_templates.sql`
- `4732_email_outbox_messages_events.sql`
- `4733_email_preferences_suppressions.sql`
- `4734_email_automation.sql`
- `4735_email_analytics.sql`
- `4736_email_rls_and_grants.sql`

Every table has `ENABLE` + `FORCE ROW LEVEL SECURITY`. Global config/admin tables are admin-read/admin-all; outbox/messages/runs are tenant-scoped by `org_id = current_org_id()`; events inherit tenant scope from their message; users can read/insert/update only their own `user_email_preferences`. Only `service_role` receives broad write grants; `anon` receives none.

## 3. Compatibility and existing behavior

- `apps/web/src/features/billing/email.ts` keeps `TransactionalEmailInput`, `TransactionalEmailResult`, `sendTransactionalEmail`, `deliverBillingVerificationEmail` and `deliverInvoiceEmail`. They now call `@getlayers/email-core/compat` `sendEmail()`, which writes `email_outbox` and processes through the same consumer/providers.
- Billing webhook logic in `apps/web/src/lib/services/billing.ts` preserves existing payment/invoice logic and adds best-effort `emitEmailEvent()` calls after success paths (subscription activated, payment succeeded, cancelled/expired, refund/payment failed, credits granted). Email failures never fail payment processing.
- `notify()` in `features/activity/activity.ts` continues to persist in-app notifications; when a user explicitly enables an email channel for a notification type it bridges to `system.notification` on the email event bus.
- Strict Clerk auth gates, admin allowlist middleware, existing templates, connectors, invoices, billing profile gate and Phase 1–45 tests are preserved.

## 4. Admin and user surfaces

- `/admin/email` overview + `/admin/email/templates`, `/new`, `/[templateId]`, `/[templateId]/versions`, `/[templateId]/preview`, `/categories`, `/categories/[categoryKey]`, `/providers`, `/providers/[providerKey]`, `/routing`, `/automation`, `/new`, `/[ruleId]`, `/schedules`, `/preferences`, `/analytics`, `/analytics/deliverability|bounces|clicks|opens`, `/queue`, `/dlq`, `/logs`, `/compliance`, `/sender-domains`, `/test`.
- `/dashboard/settings/email` user preference UI.
- `/settings/email/unsubscribe/[token]` public unsubscribe landing.
- APIs: `/api/email/{preferences,unsubscribe/[token],track/open/[messageId],track/click/[messageId],events,privacy/export}`, `/api/webhooks/{resend,sendgrid,postmark,ses}`, `/api/admin/email/*`, `/api/cron/email-*`.
- Worker jobs added to `WORKER_JOBS` default: `email-outbox-consumer`, `email-provider-health-check`, `email-domain-verify-poll`, `email-automation-scheduler`, `email-analytics-rollup`, `email-dlq-retry`, `email-suppression-cleanup`, `email-subscription-lifecycle`.

## 5. External dependencies requiring production credentials

Live delivery, live health checks and DNS verification require real provider credentials and DNS records. Automated tests use the documented `mock` adapter plus signed webhook fixtures; no real provider API keys are required for the test suite. SES SNS webhook verification supports Amazon SNS certificate verification in production and a HMAC path for internal integration tests via `AWS_SES_WEBHOOK_SECRET`.

## 6. Verification evidence (final run)

- Web unit/integration/security suite: **44 files / 229 tests passed** (112.99 s), including new `email-control-plane.test.ts` (**16 tests**) and `email-control-plane-security.test.ts` (**3 tests**) and existing billing invoice regression suite.
- New package unit tests: `email-templates` 2 passed, `email-automation` 2 passed, `email-analytics` 1 passed, `email-core` 2 passed.
- Existing regression suites: `@getlayers/db` 4 files / 20 tests passed; `@getlayers/worker` 1 file / 3 tests passed.
- Workspace `check-types`: 45/45 tasks passed; workspace `lint`: 45/45 tasks passed.
- Production web build (`ALLOW_DEMO_MODE=true`): passed (35.39 s incremental; 127.39 s clean run earlier in the same round).
- Static gates: security invariants 1002 source files; RLS 320 public tables; destructive SQL 164 migration files; migration mirror 82/82 identical.
- Commands: `corepack pnpm --filter @getlayers/web test`, `corepack pnpm check-types`, `corepack pnpm lint`, `corepack pnpm --filter @getlayers/web build`, `node scripts/security-invariants.mjs`, `node packages/db/scripts/check-rls.mjs`, `node scripts/check-destructive-sql.mjs`.
