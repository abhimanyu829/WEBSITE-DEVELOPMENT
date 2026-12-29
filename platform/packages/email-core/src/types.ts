export type EmailEventRecord = Record<string, unknown>;

export interface EmailProviderRow {
  id: string;
  provider_key: string;
  display_name: string;
  is_enabled: boolean;
  is_default: boolean;
  api_key_env_var: string;
  webhook_secret_env_var?: string | null;
  sender_domain_verified?: boolean;
  dkim_verified?: boolean;
  spf_verified?: boolean;
  dmarc_verified?: boolean;
  health_status?: "unknown" | "healthy" | "degraded" | "down";
  last_health_check_at?: string | null;
  rate_limit_per_second?: number;
  rate_limit_per_day?: number;
  timeout_ms?: number;
  max_retries?: number;
  supports_open_tracking?: boolean;
  supports_click_tracking?: boolean;
  webhook_url?: string | null;
  metadata?: Record<string, unknown> | null;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface EmailCategoryRow {
  id: string;
  category_key: string;
  display_name: string;
  description?: string | null;
  is_enabled: boolean;
  provider_key?: string | null;
  from_name: string;
  from_email: string;
  reply_to_email?: string | null;
  rate_limit_per_user_hour: number;
  rate_limit_per_user_day: number;
  rate_limit_per_org_day: number;
  rate_limit_global_day: number;
  opt_out_policy: "never" | "security" | "optional" | "marketing";
  delay_seconds: number;
  dedup_window_seconds: number;
  open_tracking?: boolean;
  click_tracking?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface EmailTemplateRow {
  id: string;
  template_key: string;
  category_key: string;
  name: string;
  description?: string | null;
  current_version_id?: string | null;
  status: "draft" | "in_review" | "active" | "retired";
  sender_from_name?: string | null;
  sender_from_email?: string | null;
  reply_to_email?: string | null;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface EmailTemplateVersionRow {
  id: string;
  template_id: string;
  version: number;
  subject_line: string;
  preheader_text?: string | null;
  html_body: string;
  plain_text_body?: string | null;
  variables_schema?: Record<string, unknown>;
  render_helper_version?: string;
  status: "draft" | "in_review" | "active" | "retired";
  created_by?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  change_note?: string | null;
  created_at?: string;
}

export interface EmailMessageRow {
  id: string;
  outbox_id?: string | number | null;
  org_id?: string | null;
  user_id?: string | null;
  recipient_email: string;
  recipient_name?: string | null;
  template_key: string;
  template_version: number;
  subject: string;
  category_key: string;
  provider_key: string;
  provider_message_id?: string | null;
  html_body_hash?: string | null;
  html_body_storage_key?: string | null;
  plain_text_body?: string | null;
  status: "queued" | "sent" | "delivered" | "bounced" | "complained" | "opened" | "clicked" | "failed" | "unsubscribed" | "skipped";
  sent_at?: string | null;
  delivered_at?: string | null;
  bounced_at?: string | null;
  bounce_type?: string | null;
  bounce_reason?: string | null;
  complained_at?: string | null;
  opened_at?: string | null;
  first_clicked_at?: string | null;
  unsubscribed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface EmailOutboxRow {
  id: string;
  event_key: string;
  category_key: string;
  org_id?: string | null;
  user_id?: string | null;
  recipient_email?: string | null;
  payload: Record<string, unknown>;
  idempotency_key?: string | null;
  scheduled_at?: string;
  status: "pending" | "processing" | "sent" | "failed" | "dead" | "cancelled" | "skipped";
  attempts: number;
  last_error?: string | null;
  locked_by?: string | null;
  locked_at?: string | null;
  created_at?: string;
  processed_at?: string | null;
  next_retry_at?: string | null;
}

export interface EmailEventPayload {
  orgId?: string | null;
  userId?: string | null;
  recipientOverride?: string | null;
  recipient?: string | null;
  recipients?: string[];
  recipientName?: string | null;
  variables?: Record<string, unknown>;
  idempotencyKey?: string | null;
  skipAutomation?: boolean;
  test?: boolean;
  versionId?: string | null;
  categoryKey?: string | null;
  subject?: string | null;
  html?: string | null;
  text?: string | null;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface EmailPreferences {
  user_id: string;
  transactional: boolean;
  security: boolean;
  lifecycle: boolean;
  product_updates: boolean;
  billing_reminders: boolean;
  usage_digests: boolean;
  marketing: boolean;
  surveys: boolean;
  digest_frequency: "daily" | "weekly" | "monthly" | "never";
  unsubscribed_all_at?: string | null;
  updated_at?: string;
}

export const DEFAULT_EMAIL_PREFERENCES: Omit<EmailPreferences, "user_id"> = {
  transactional: true,
  security: true,
  lifecycle: true,
  product_updates: true,
  billing_reminders: true,
  usage_digests: true,
  marketing: false,
  surveys: true,
  digest_frequency: "weekly",
  unsubscribed_all_at: null,
};

export interface EmailResult {
  delivered: boolean;
  simulated: boolean;
  messageId?: string;
  outboxId?: string;
  status?: string;
  skippedReason?: string;
  providerKey?: string;
}

export interface ProviderSendInput {
  provider: EmailProviderRow;
  fromName: string;
  fromEmail: string;
  replyTo?: string | null;
  to: string[];
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  timeoutMs: number;
}

export interface ProviderSendResult {
  ok: boolean;
  providerMessageId?: string;
  statusCode?: number;
  errorCode?: string;
  retryable?: boolean;
  permanent?: boolean;
  simulated?: boolean;
}
