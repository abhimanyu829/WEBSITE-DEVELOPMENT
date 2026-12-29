import { getStore, nowIso } from "@getlayers/db";
import { readEnv } from "@getlayers/shared/env";
import { EMAIL_SEED_TEMPLATES, buildTemplateFromDefinition } from "@getlayers/email-templates";
import type { EmailCategoryRow, EmailProviderRow, EmailTemplateRow, EmailTemplateVersionRow } from "./types";

const DEFAULT_FROM_NAME = () => readEnv("EMAIL_DEFAULT_FROM_NAME") || "ABHIBHIDEVELOPER";
const DEFAULT_FROM_EMAIL = () => readEnv("EMAIL_DEFAULT_FROM_EMAIL") || "noreply@abhibhideveloper.tech";
const DEFAULT_REPLY_TO = () => readEnv("EMAIL_DEFAULT_REPLY_TO") || "support@abhibhideveloper.tech";
const APP_URL = () => (readEnv("NEXT_PUBLIC_PLATFORM_URL") || readEnv("NEXT_PUBLIC_APP_URL") || "https://app.abhibhideveloper.tech").replace(/\/$/, "");

export const EMAIL_CATEGORY_SEEDS: Array<Omit<EmailCategoryRow, "id" | "created_at" | "updated_at">> = [
  { category_key: "auth", display_name: "Authentication", description: "OTP, password resets, magic links and account verification.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "security@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 20, rate_limit_per_user_day: 100, rate_limit_per_org_day: 1000, rate_limit_global_day: 100000, opt_out_policy: "never", delay_seconds: 0, dedup_window_seconds: 0, open_tracking: false, click_tracking: false },
  { category_key: "security", display_name: "Security alerts", description: "Critical account and security notifications that are always sent.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "security@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 30, rate_limit_per_user_day: 150, rate_limit_per_org_day: 1500, rate_limit_global_day: 100000, opt_out_policy: "security", delay_seconds: 0, dedup_window_seconds: 0, open_tracking: false, click_tracking: false },
  { category_key: "billing", display_name: "Billing & subscriptions", description: "Invoices, payments, renewals, trials and credit reminders.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "billing@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 20, rate_limit_per_user_day: 100, rate_limit_per_org_day: 500, rate_limit_global_day: 100000, opt_out_policy: "optional", delay_seconds: 0, dedup_window_seconds: 0, open_tracking: false, click_tracking: false },
  { category_key: "account", display_name: "Account lifecycle", description: "Deletion requests, schedules and confirmations.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "account@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 10, rate_limit_per_user_day: 30, rate_limit_per_org_day: 200, rate_limit_global_day: 100000, opt_out_policy: "never", delay_seconds: 0, dedup_window_seconds: 0, open_tracking: false, click_tracking: false },
  { category_key: "onboarding", display_name: "Onboarding & lifecycle", description: "Welcome, setup checklists, tips and first project milestones.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "hello@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 10, rate_limit_per_user_day: 30, rate_limit_per_org_day: 500, rate_limit_global_day: 100000, opt_out_policy: "optional", delay_seconds: 0, dedup_window_seconds: 86400, open_tracking: false, click_tracking: false },
  { category_key: "feature", display_name: "Feature announcements", description: "New features, beta invitations and upgrade recommendations.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "product@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 10, rate_limit_per_user_day: 30, rate_limit_per_org_day: 500, rate_limit_global_day: 50000, opt_out_policy: "optional", delay_seconds: 0, dedup_window_seconds: 3600, open_tracking: false, click_tracking: false },
  { category_key: "product", display_name: "Product usage", description: "Usage digests, quota warnings and API notices.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "product@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 10, rate_limit_per_user_day: 40, rate_limit_per_org_day: 500, rate_limit_global_day: 100000, opt_out_policy: "optional", delay_seconds: 0, dedup_window_seconds: 3600, open_tracking: false, click_tracking: false },
  { category_key: "service", display_name: "Service activation", description: "Deployments, domains, SSL, connectors, MCP and agent runs.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "notifications@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 30, rate_limit_per_user_day: 200, rate_limit_per_org_day: 2000, rate_limit_global_day: 100000, opt_out_policy: "optional", delay_seconds: 0, dedup_window_seconds: 0, open_tracking: false, click_tracking: false },
  { category_key: "admin", display_name: "Admin alerts", description: "Platform security, billing anomaly and infrastructure alerts.", is_enabled: true, provider_key: null, from_name: "ABHIBHIDEVELOPER Alerts", from_email: "alerts@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 1000, rate_limit_per_user_day: 5000, rate_limit_per_org_day: 5000, rate_limit_global_day: 100000, opt_out_policy: "never", delay_seconds: 0, dedup_window_seconds: 0, open_tracking: false, click_tracking: false },
  { category_key: "marketing", display_name: "Marketing", description: "Newsletters, promotions, re-engagement and referral invites. Requires explicit opt-in.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "marketing@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 5, rate_limit_per_user_day: 20, rate_limit_per_org_day: 1000, rate_limit_global_day: 20000, opt_out_policy: "marketing", delay_seconds: 0, dedup_window_seconds: 86400, open_tracking: false, click_tracking: false },
  { category_key: "promo", display_name: "Promotional", description: "Credits, referral rewards and coupon offers.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "offers@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 5, rate_limit_per_user_day: 20, rate_limit_per_org_day: 1000, rate_limit_global_day: 20000, opt_out_policy: "marketing", delay_seconds: 0, dedup_window_seconds: 86400, open_tracking: false, click_tracking: false },
  { category_key: "survey", display_name: "Surveys & feedback", description: "NPS, cancellation and feature feedback requests.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: "feedback@abhibhideveloper.tech", reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 5, rate_limit_per_user_day: 20, rate_limit_per_org_day: 500, rate_limit_global_day: 20000, opt_out_policy: "optional", delay_seconds: 0, dedup_window_seconds: 86400, open_tracking: false, click_tracking: false },
  { category_key: "system", display_name: "System & compatibility", description: "Compatibility shim and notification bridge emails.", is_enabled: true, provider_key: null, from_name: DEFAULT_FROM_NAME(), from_email: DEFAULT_FROM_EMAIL(), reply_to_email: DEFAULT_REPLY_TO(), rate_limit_per_user_hour: 30, rate_limit_per_user_day: 200, rate_limit_per_org_day: 2000, rate_limit_global_day: 100000, opt_out_policy: "never", delay_seconds: 0, dedup_window_seconds: 0, open_tracking: false, click_tracking: false },
];

export const EMAIL_PROVIDER_SEEDS: Array<Omit<EmailProviderRow, "id" | "created_at" | "updated_at">> = [
  { provider_key: "resend", display_name: "Resend", is_enabled: false, is_default: false, api_key_env_var: "RESEND_API_KEY", webhook_secret_env_var: "RESEND_WEBHOOK_SECRET", sender_domain_verified: false, dkim_verified: false, spf_verified: false, dmarc_verified: false, health_status: "unknown", last_health_check_at: null, rate_limit_per_second: 100, rate_limit_per_day: 100000, timeout_ms: 15000, max_retries: 5, supports_open_tracking: false, supports_click_tracking: true, webhook_url: `${APP_URL()}/api/webhooks/resend`, metadata: {} },
  { provider_key: "sendgrid", display_name: "SendGrid", is_enabled: false, is_default: false, api_key_env_var: "SENDGRID_API_KEY", webhook_secret_env_var: "SENDGRID_WEBHOOK_SECRET", sender_domain_verified: false, dkim_verified: false, spf_verified: false, dmarc_verified: false, health_status: "unknown", last_health_check_at: null, rate_limit_per_second: 100, rate_limit_per_day: 100000, timeout_ms: 15000, max_retries: 5, supports_open_tracking: true, supports_click_tracking: true, webhook_url: `${APP_URL()}/api/webhooks/sendgrid`, metadata: {} },
  { provider_key: "postmark", display_name: "Postmark", is_enabled: false, is_default: false, api_key_env_var: "POSTMARK_API_TOKEN", webhook_secret_env_var: "POSTMARK_WEBHOOK_SECRET", sender_domain_verified: false, dkim_verified: false, spf_verified: false, dmarc_verified: false, health_status: "unknown", last_health_check_at: null, rate_limit_per_second: 100, rate_limit_per_day: 100000, timeout_ms: 15000, max_retries: 5, supports_open_tracking: true, supports_click_tracking: true, webhook_url: `${APP_URL()}/api/webhooks/postmark`, metadata: {} },
  { provider_key: "ses", display_name: "Amazon SES", is_enabled: false, is_default: false, api_key_env_var: "AWS_SES_ACCESS_KEY_ID", webhook_secret_env_var: "AWS_SES_SNS_TOPIC_ARN", sender_domain_verified: false, dkim_verified: false, spf_verified: false, dmarc_verified: false, health_status: "unknown", last_health_check_at: null, rate_limit_per_second: 100, rate_limit_per_day: 100000, timeout_ms: 15000, max_retries: 5, supports_open_tracking: false, supports_click_tracking: false, webhook_url: `${APP_URL()}/api/webhooks/ses`, metadata: {} },
];

async function insertOnce<T>(table: string, filter: Record<string, unknown>, row: Record<string, unknown>): Promise<T> {
  const store = getStore();
  const existing = await store.getOne<T>(table, filter);
  if (existing) return existing;
  try {
    return (await store.insertRow(table, row)) as unknown as T;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/duplicate|unique|23505/i.test(message)) {
      const retry = await store.getOne<T>(table, filter);
      if (retry) return retry;
    }
    throw error;
  }
}

let seedPromise: Promise<void> | null = null;

export async function ensureEmailSeed(): Promise<void> {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    const store = getStore();
    const now = nowIso();
    for (const provider of EMAIL_PROVIDER_SEEDS) {
      await insertOnce("email_providers", { provider_key: provider.provider_key }, { ...provider, created_at: now, updated_at: now });
    }
    for (const category of EMAIL_CATEGORY_SEEDS) {
      const values: Record<string, unknown> = { ...category };
      for (const key of ["from_name", "from_email", "reply_to_email"]) {
        if (values[key] === undefined) values[key] = category[key as keyof typeof category];
      }
      await insertOnce("email_categories", { category_key: category.category_key }, { ...values, created_at: now, updated_at: now });
    }
    for (const def of EMAIL_SEED_TEMPLATES) {
      const existing = await store.getOne<EmailTemplateRow>("email_templates", { template_key: def.templateKey });
      if (existing) {
        if (!existing.current_version_id) {
          const rendered = buildTemplateFromDefinition(def);
          const version = await insertOnce<EmailTemplateVersionRow>(
            "email_template_versions",
            { template_id: existing.id, version: 1 },
            {
              template_id: existing.id,
              version: 1,
              subject_line: def.subjectLine,
              preheader_text: def.preheaderText,
              html_body: rendered.html,
              plain_text_body: rendered.text,
              variables_schema: def.variablesSchema,
              render_helper_version: "v1",
              status: "active",
              created_by: null,
              approved_by: null,
              approved_at: now,
              change_note: "Seeded template",
              created_at: now,
            },
          );
          await store.updateRows("email_templates", { id: existing.id }, { current_version_id: version.id, status: "active", updated_at: now });
        }
        continue;
      }
      const template = await insertOnce<EmailTemplateRow>("email_templates", { template_key: def.templateKey }, {
        template_key: def.templateKey,
        category_key: def.categoryKey,
        name: def.name,
        description: def.description,
        current_version_id: null,
        status: "active",
        sender_from_name: null,
        sender_from_email: null,
        reply_to_email: null,
        created_by: null,
        created_at: now,
        updated_at: now,
      });
      const rendered = buildTemplateFromDefinition(def);
      const version = await insertOnce<EmailTemplateVersionRow>("email_template_versions", { template_id: template.id, version: 1 }, {
        template_id: template.id,
        version: 1,
        subject_line: def.subjectLine,
        preheader_text: def.preheaderText,
        html_body: rendered.html,
        plain_text_body: rendered.text,
        variables_schema: def.variablesSchema,
        render_helper_version: "v1",
        status: "active",
        created_by: null,
        approved_by: null,
        approved_at: now,
        change_note: "Seeded template",
        created_at: now,
      });
      await store.updateRows("email_templates", { id: template.id }, { current_version_id: version.id, status: "active", updated_at: now });
    }
    await insertOnce("email_sender_domains", { domain: "abhibhideveloper.tech" }, {
      domain: "abhibhideveloper.tech",
      provider_key: "resend",
      dkim_records: { selector: "mail", public_key: "platform-managed", dns_value: "v=DKIM1; k=rsa; p=PLATFORM_MANAGED", note: "Platform default domain records are managed in production infrastructure." },
      spf_record: "v=spf1 include:amazonses.com include:_spf.resend.com ~all",
      dmarc_record: "v=DMARC1; p=quarantine; rua=mailto:dmarc@abhibhideveloper.tech",
      verification_status: "fully_verified",
      dkim_verified: true,
      spf_verified: true,
      dmarc_verified: true,
      last_checked_at: now,
      created_at: now,
      updated_at: now,
    });
  })().catch((error) => {
    seedPromise = null;
    throw error;
  });
  return seedPromise;
}

export async function resetEmailSeedLock(): Promise<void> {
  seedPromise = null;
}
