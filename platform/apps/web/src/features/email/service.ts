import { randomUUID } from "node:crypto";
import { getStore, nowIso } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { SAMPLE_EMAIL_VARIABLES } from "@getlayers/email-core";
import {
  cancelQueuedEmail,
  canonicalEmailEventKey,
  checkEmailAccessibility,
  createSenderDomain,
  emitEmailEvent,
  ensureEmailSeed,
  getEmailComplianceSettings,
  getUserEmailPreferences,
  isProviderConfigured,
  processEmailOutboxById,
  publicProviderView,
  publicSenderDomainView,
  requeueDeadLetter,
  renderStoredEmail,
  resolveEmailTemplate,
  rollupEmailAnalytics,
  runAllEmailProviderHealthChecks,
  runEmailProviderHealthCheck,
  verifySenderDomain,
} from "@getlayers/email-core";
import type { EmailCategoryRow, EmailMessageRow, EmailOutboxRow, EmailPreferences, EmailProviderRow, EmailTemplateRow, EmailTemplateVersionRow } from "@getlayers/email-core";
import { simulateAutomationRule } from "@getlayers/email-automation";
import type { AutomationAction, AutomationRuleRow } from "@getlayers/email-automation";
import { getEmailAnalyticsSummary, rollupDaily } from "@getlayers/email-analytics";

function listEmailAvailableVariables(): string[] {
  return Array.from(new Set([...Object.keys(SAMPLE_EMAIL_VARIABLES), "recipient_name", "recipient_email_domain", "unsubscribe_url", "preferences_url"])).sort();
}

function cleanRow(row: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...row };
  delete copy.payload;
  delete copy.locked_by;
  delete copy.locked_at;
  return copy;
}

function maskEmail(value: unknown): string {
  const email = String(value ?? "");
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  void domain;
  return `${local.slice(0, 1)}***@***`;
}

async function audit(input: { auth: AuthContext; action: string; resourceType: string; resourceId?: string | null; metadata?: Record<string, unknown> }): Promise<void> {
  await getStore().writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: input.action,
    resource_type: input.resourceType,
    resource_id: input.resourceId ?? null,
    metadata: input.metadata ?? {},
  });
}

export async function getEmailAdminOverview(): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const [analytics, providers, categories, templates, domains, rules, messages] = await Promise.all([
    getEmailAnalyticsSummary({ store }),
    store.list<EmailProviderRow>("email_providers", {}, { orderBy: "created_at", ascending: true }),
    store.list<EmailCategoryRow>("email_categories", {}, { orderBy: "category_key", ascending: true }),
    store.list<EmailTemplateRow>("email_templates", {}, { orderBy: "template_key", ascending: true }),
    store.list<Record<string, unknown>>("email_sender_domains", {}, { orderBy: "created_at", ascending: false }),
    store.list<AutomationRuleRow>("email_automation_rules", {}, { orderBy: "created_at", ascending: false, limit: 50 }),
    store.list<EmailMessageRow>("email_messages", {}, { orderBy: "created_at", ascending: false, limit: 50 }),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const todayMessages = messages.filter((row) => String(row.created_at ?? "").slice(0, 10) === today);
  return {
    analytics,
    counts: {
      providers: providers.length,
      enabledProviders: providers.filter((provider) => provider.is_enabled).length,
      categories: categories.length,
      templates: templates.length,
      activeTemplates: templates.filter((template) => template.status === "active").length,
      senderDomains: domains.length,
      automationRules: rules.length,
      messages: messages.length,
      sentToday: todayMessages.length,
    },
    providers: providers.map(publicProviderView),
    categories: categories.map((category) => ({ ...category })),
    templates: templates.slice(0, 12),
    senderDomains: domains.map(publicSenderDomainView),
    automationRules: rules,
    recentMessages: messages.slice(0, 10).map((row) => ({ id: row.id, templateKey: row.template_key, categoryKey: row.category_key, providerKey: row.provider_key, status: row.status, subject: row.subject, recipientMasked: maskEmail(row.recipient_email), createdAt: row.created_at ?? null })),
  };
}

export async function listEmailTemplatesAdmin(): Promise<Array<Record<string, unknown>>> {
  await ensureEmailSeed();
  const store = getStore();
  const [templates, versions, categories] = await Promise.all([
    store.list<EmailTemplateRow>("email_templates", {}, { orderBy: "template_key", ascending: true }),
    store.list<EmailTemplateVersionRow>("email_template_versions", {}, { orderBy: "version", ascending: false }),
    store.list<EmailCategoryRow>("email_categories", {}, { orderBy: "category_key", ascending: true }),
  ]);
  return templates.map((template) => {
    const templateVersions = versions.filter((version) => version.template_id === template.id);
    const current = templateVersions.find((version) => version.id === template.current_version_id) ?? null;
    return {
      id: template.id,
      templateKey: template.template_key,
      categoryKey: template.category_key,
      name: template.name,
      description: template.description ?? null,
      status: template.status,
      currentVersionId: template.current_version_id ?? null,
      currentVersion: current?.version ?? null,
      subjectLine: current?.subject_line ?? null,
      versionsCount: templateVersions.length,
      category: categories.find((category) => category.category_key === template.category_key)?.display_name ?? template.category_key,
      updatedAt: template.updated_at ?? null,
    };
  });
}

export async function getEmailTemplateAdmin(templateId: string): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const template = await store.getOne<EmailTemplateRow>("email_templates", { id: templateId });
  if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
  const versions = await store.list<EmailTemplateVersionRow>("email_template_versions", { template_id: template.id }, { orderBy: "version", ascending: false });
  const categories = await store.list<EmailCategoryRow>("email_categories", {}, { orderBy: "category_key", ascending: true });
  return { template, versions, categories, sampleVariables: SAMPLE_EMAIL_VARIABLES, availableVariables: listEmailAvailableVariables() };
}

export async function createEmailTemplateAdmin(input: {
  auth: AuthContext;
  templateKey: string;
  categoryKey: string;
  name: string;
  description?: string | null | undefined;
  subjectLine: string;
  preheaderText?: string | null | undefined;
  htmlBody: string;
  plainTextBody?: string | null | undefined;
  variablesSchema?: Record<string, unknown> | undefined;
  senderFromName?: string | null | undefined;
  senderFromEmail?: string | null | undefined;
  replyToEmail?: string | null | undefined;
  changeNote?: string | null | undefined;
}): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const key = input.templateKey.trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,100}$/i.test(key)) throw new AppError("VALIDATION_ERROR", "Template key must use letters, numbers, dots, dashes or underscores.", 400);
  const canonicalKey = canonicalEmailEventKey(key);
  const existing = await store.getOne<EmailTemplateRow>("email_templates", { template_key: canonicalKey });
  if (existing) throw new AppError("CONFLICT", "A template with this key already exists.", 409);
  const category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: input.categoryKey });
  if (!category) throw new AppError("VALIDATION_ERROR", "Select a valid email category.", 400);
  if (!input.name.trim() || !input.subjectLine.trim() || !input.htmlBody.trim()) throw new AppError("VALIDATION_ERROR", "Name, subject line and HTML body are required.", 400);
  const now = nowIso();
  const template = await store.insertRow("email_templates", {
    template_key: canonicalKey,
    category_key: input.categoryKey,
    name: input.name.trim(),
    description: input.description ?? null,
    current_version_id: null,
    status: "draft",
    sender_from_name: input.senderFromName ?? null,
    sender_from_email: input.senderFromEmail ?? null,
    reply_to_email: input.replyToEmail ?? null,
    created_by: input.auth.userId,
    created_at: now,
    updated_at: now,
  }) as unknown as EmailTemplateRow;
  const version = await store.insertRow("email_template_versions", {
    template_id: template.id,
    version: 1,
    subject_line: input.subjectLine.trim(),
    preheader_text: input.preheaderText ?? null,
    html_body: input.htmlBody,
    plain_text_body: input.plainTextBody ?? null,
    variables_schema: input.variablesSchema ?? { recipient_name: { type: "string", required: true } },
    render_helper_version: "v1",
    status: "draft",
    created_by: input.auth.userId,
    approved_by: null,
    approved_at: null,
    change_note: input.changeNote ?? "Initial version",
    created_at: now,
  }) as unknown as EmailTemplateVersionRow;
  await audit({ auth: input.auth, action: "admin.email.template_created", resourceType: "email_template", resourceId: template.id, metadata: { templateKey: canonicalKey, categoryKey: input.categoryKey, version: 1 } });
  return { template, version };
}

export async function updateEmailTemplateAdmin(input: {
  auth: AuthContext;
  templateId: string;
  patch: { name?: string | undefined; description?: string | null | undefined; categoryKey?: string | undefined; senderFromName?: string | null | undefined; senderFromEmail?: string | null | undefined; replyToEmail?: string | null | undefined; status?: "draft" | "in_review" | "active" | "retired" | undefined };
}): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const template = await store.getOne<EmailTemplateRow>("email_templates", { id: input.templateId });
  if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (input.patch.name !== undefined) patch.name = input.patch.name.trim();
  if (input.patch.description !== undefined) patch.description = input.patch.description;
  if (input.patch.categoryKey !== undefined) {
    const category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: input.patch.categoryKey });
    if (!category) throw new AppError("VALIDATION_ERROR", "Invalid category.", 400);
    patch.category_key = input.patch.categoryKey;
  }
  if (input.patch.senderFromName !== undefined) patch.sender_from_name = input.patch.senderFromName;
  if (input.patch.senderFromEmail !== undefined) patch.sender_from_email = input.patch.senderFromEmail;
  if (input.patch.replyToEmail !== undefined) patch.reply_to_email = input.patch.replyToEmail;
  if (input.patch.status !== undefined) patch.status = input.patch.status;
  const updated = (await store.updateRows("email_templates", { id: template.id }, patch))[0] ?? template;
  await audit({ auth: input.auth, action: "admin.email.template_updated", resourceType: "email_template", resourceId: template.id, metadata: { fields: Object.keys(patch).filter((key) => key !== "updated_at") } });
  return { template: updated };
}

export async function createEmailTemplateVersionAdmin(input: {
  auth: AuthContext;
  templateId: string;
  subjectLine: string;
  preheaderText?: string | null | undefined;
  htmlBody: string;
  plainTextBody?: string | null | undefined;
  variablesSchema?: Record<string, unknown> | undefined;
  changeNote?: string | null | undefined;
  submitForReview?: boolean | undefined;
}): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const template = await store.getOne<EmailTemplateRow>("email_templates", { id: input.templateId });
  if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
  const versions = await store.list<EmailTemplateVersionRow>("email_template_versions", { template_id: template.id }, { orderBy: "version", ascending: false, limit: 5 });
  const nextVersion = (versions[0]?.version ?? 0) + 1;
  const now = nowIso();
  const version = await store.insertRow("email_template_versions", {
    template_id: template.id,
    version: nextVersion,
    subject_line: input.subjectLine.trim(),
    preheader_text: input.preheaderText ?? null,
    html_body: input.htmlBody,
    plain_text_body: input.plainTextBody ?? null,
    variables_schema: input.variablesSchema ?? versions[0]?.variables_schema ?? {},
    render_helper_version: "v1",
    status: input.submitForReview ? "in_review" : "draft",
    created_by: input.auth.userId,
    approved_by: null,
    approved_at: null,
    change_note: input.changeNote ?? `Version ${nextVersion}`,
    created_at: now,
  }) as unknown as EmailTemplateVersionRow;
  if (input.submitForReview) await store.updateRows("email_templates", { id: template.id }, { status: "in_review", updated_at: now });
  await audit({ auth: input.auth, action: "admin.email.template_version_created", resourceType: "email_template_version", resourceId: version.id, metadata: { templateId: template.id, version: nextVersion } });
  return { version, template };
}

export async function approveEmailTemplateVersionAdmin(input: { auth: AuthContext; templateId: string; versionId?: string | null }): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const template = await store.getOne<EmailTemplateRow>("email_templates", { id: input.templateId });
  if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
  const versions = await store.list<EmailTemplateVersionRow>("email_template_versions", { template_id: template.id }, { orderBy: "version", ascending: false });
  const version = input.versionId ? versions.find((entry) => entry.id === input.versionId) : versions[0];
  if (!version) throw new AppError("NOT_FOUND", "Template version not found.", 404);
  const now = nowIso();
  for (const existing of versions) {
    if (existing.id === version.id) continue;
    if (existing.status === "active") await store.updateRows("email_template_versions", { id: existing.id }, { status: "retired" });
  }
  const approved = (await store.updateRows("email_template_versions", { id: version.id }, { status: "active", approved_by: input.auth.userId, approved_at: now, change_note: version.change_note ?? null }))[0] ?? version;
  const updatedTemplate = (await store.updateRows("email_templates", { id: template.id }, { current_version_id: version.id, status: "active", updated_at: now }))[0] ?? template;
  await audit({ auth: input.auth, action: "admin.email.template_approved", resourceType: "email_template_version", resourceId: version.id, metadata: { templateId: template.id, version: version.version, templateKey: template.template_key } });
  return { template: updatedTemplate, version: approved };
}

export async function previewEmailTemplateAdmin(input: { templateId: string; versionId?: string | null; variables?: Record<string, unknown> }): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const template = await store.getOne<EmailTemplateRow>("email_templates", { id: input.templateId });
  if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
  const version = input.versionId
    ? await store.getOne<EmailTemplateVersionRow>("email_template_versions", { id: input.versionId, template_id: template.id })
    : template.current_version_id
      ? await store.getOne<EmailTemplateVersionRow>("email_template_versions", { id: template.current_version_id })
      : (await store.list<EmailTemplateVersionRow>("email_template_versions", { template_id: template.id }, { orderBy: "version", ascending: false, limit: 1 }))[0] ?? null;
  if (!version) throw new AppError("NOT_FOUND", "Template version not found.", 404);
  const category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: template.category_key });
  if (!category) throw new AppError("NOT_FOUND", "Email category not found.", 404);
  const variables: Record<string, unknown> = { ...SAMPLE_EMAIL_VARIABLES, ...(input.variables ?? {}), unsubscribe_url: "https://app.abhibhideveloper.tech/dashboard/settings/email", preferences_url: "https://app.abhibhideveloper.tech/dashboard/settings/email" };
  const rendered = await renderStoredEmail({
    store,
    template,
    version,
    variables,
    recipient: { email: "preview@example.test", name: String(variables.recipient_name ?? "Preview User") },
    category,
    eventKey: template.template_key,
    preview: true,
  });
  const accessibility = checkEmailAccessibility(rendered.html, { marketing: ["marketing", "promo", "survey"].includes(template.category_key) });
  return {
    templateKey: template.template_key,
    version: version.version,
    versionId: version.id,
    versionStatus: version.status,
    subject: rendered.subject,
    preheader: rendered.preheader,
    html: rendered.html,
    text: rendered.text,
    headers: rendered.headers,
    accessibility,
    variablesSchema: version.variables_schema ?? {},
  };
}

export async function testSendEmailAdmin(input: { auth: AuthContext; templateId?: string | null; templateKey?: string | null; versionId?: string | null; to: string; variables?: Record<string, unknown>; confirm: boolean }): Promise<Record<string, unknown>> {
  if (input.confirm !== true) throw new AppError("VALIDATION_ERROR", "Test sends require explicit confirmation.", 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.to)) throw new AppError("VALIDATION_ERROR", "Enter a valid test recipient email.", 400);
  await ensureEmailSeed();
  const store = getStore();
  let templateKey = input.templateKey ?? null;
  let versionId = input.versionId ?? null;
  if (input.templateId) {
    const template = await store.getOne<EmailTemplateRow>("email_templates", { id: input.templateId });
    if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
    templateKey = template.template_key;
    if (!versionId && template.current_version_id) versionId = template.current_version_id;
  }
  if (!templateKey) throw new AppError("VALIDATION_ERROR", "Template is required for a test send.", 400);
  const emitted = await emitEmailEvent(templateKey, {
    recipientOverride: input.to,
    variables: input.variables ?? { ...SAMPLE_EMAIL_VARIABLES },
    test: true,
    versionId,
    idempotencyKey: `test:${randomUUID()}`,
    metadata: { test: true, actorUserId: input.auth.userId },
  });
  const result = await processEmailOutboxById(emitted.outboxId);
  await audit({ auth: input.auth, action: "admin.email.test_sent", resourceType: "email_outbox", resourceId: emitted.outboxId, metadata: { templateKey, templateVersionId: versionId, delivered: result.delivered, simulated: result.simulated, status: result.status } });
  return { result, outboxId: emitted.outboxId };
}

export async function listEmailProvidersAdmin(): Promise<Array<Record<string, unknown>>> {
  await ensureEmailSeed();
  const store = getStore();
  const providers = await store.list<EmailProviderRow>("email_providers", {}, { orderBy: "created_at", ascending: true });
  return providers.map(publicProviderView);
}

export async function updateEmailProviderAdmin(input: { auth: AuthContext; providerKey: string; reason: string; patch: Record<string, unknown> }): Promise<Record<string, unknown>> {
  if (!input.reason || input.reason.trim().length < 4) throw new AppError("VALIDATION_ERROR", "A change reason is required for provider changes.", 400);
  await ensureEmailSeed();
  const store = getStore();
  const provider = await store.getOne<EmailProviderRow>("email_providers", { provider_key: input.providerKey });
  if (!provider) throw new AppError("NOT_FOUND", "Email provider not found.", 404);
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (typeof input.patch.isEnabled === "boolean") patch.is_enabled = input.patch.isEnabled;
  if (typeof input.patch.isDefault === "boolean") patch.is_default = input.patch.isDefault;
  if (typeof input.patch.rateLimitPerSecond === "number") patch.rate_limit_per_second = Math.max(1, Math.trunc(input.patch.rateLimitPerSecond));
  if (typeof input.patch.rateLimitPerDay === "number") patch.rate_limit_per_day = Math.max(1, Math.trunc(input.patch.rateLimitPerDay));
  if (typeof input.patch.timeoutMs === "number") patch.timeout_ms = Math.min(120000, Math.max(1000, Math.trunc(input.patch.timeoutMs)));
  if (typeof input.patch.maxRetries === "number") patch.max_retries = Math.min(10, Math.max(0, Math.trunc(input.patch.maxRetries)));
  if (typeof input.patch.webhookUrl === "string" || input.patch.webhookUrl === null) patch.webhook_url = input.patch.webhookUrl;
  if (input.patch.metadata && typeof input.patch.metadata === "object") patch.metadata = input.patch.metadata;
  if (typeof input.patch.isEnabled === "boolean" && input.patch.isEnabled) {
    if (provider.provider_key !== "webhook" && !provider.provider_key.startsWith("mock") && provider.metadata?.adapter !== "mock" && !isProviderConfigured({ ...provider, ...patch } as EmailProviderRow)) {
      throw new AppError("VALIDATION_ERROR", `Configure ${provider.api_key_env_var} before enabling ${provider.display_name}.`, 400);
    }
  }
  if (patch.is_default === true) {
    const others = await store.list<EmailProviderRow>("email_providers", {}, { limit: 20 });
    for (const other of others) {
      if (other.id !== provider.id && other.is_default) await store.updateRows("email_providers", { id: other.id }, { is_default: false, updated_at: nowIso() });
    }
  }
  const updated = (await store.updateRows("email_providers", { id: provider.id }, patch))[0] as unknown as EmailProviderRow;
  await audit({ auth: input.auth, action: "admin.email.provider_updated", resourceType: "email_provider", resourceId: provider.id, metadata: { providerKey: provider.provider_key, reason: input.reason.trim().slice(0, 300), fields: Object.keys(patch).filter((key) => key !== "updated_at") } });
  return { provider: publicProviderView(updated ?? provider) };
}

export async function checkEmailProviderHealthAdmin(input: { auth: AuthContext; providerKey: string }): Promise<Record<string, unknown>> {
  const result = await runEmailProviderHealthCheck(input.providerKey);
  await audit({ auth: input.auth, action: "admin.email.provider_health_checked", resourceType: "email_provider", resourceId: result.provider.id, metadata: { providerKey: input.providerKey, success: result.success, statusCode: result.httpStatus, errorCode: result.errorCode } });
  return { provider: publicProviderView(result.provider), success: result.success, latencyMs: result.latencyMs, httpStatus: result.httpStatus, errorCode: result.errorCode };
}

export async function runAllEmailProviderHealthChecksAdmin(auth: AuthContext): Promise<Record<string, unknown>> {
  const results = await runAllEmailProviderHealthChecks();
  await audit({ auth, action: "admin.email.provider_health_checked_all", resourceType: "email_provider", resourceId: null, metadata: { count: results.length } });
  return { results };
}

export async function listEmailCategoriesAdmin(): Promise<Array<Record<string, unknown>>> {
  await ensureEmailSeed();
  const store = getStore();
  const categories = await store.list<EmailCategoryRow>("email_categories", {}, { orderBy: "category_key", ascending: true });
  const providers = await store.list<EmailProviderRow>("email_providers", {}, { orderBy: "created_at", ascending: true });
  return categories.map((category) => ({ ...category, isEnabled: category.is_enabled, providerKey: category.provider_key ?? null, providers: providers.map((provider) => ({ key: provider.provider_key, displayName: provider.display_name, isEnabled: provider.is_enabled })) }));
}

export async function updateEmailCategoryAdmin(input: { auth: AuthContext; categoryKey: string; patch: Record<string, unknown> }): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: input.categoryKey });
  if (!category) throw new AppError("NOT_FOUND", "Email category not found.", 404);
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (typeof input.patch.isEnabled === "boolean") patch.is_enabled = input.patch.isEnabled;
  if (input.patch.providerKey === null || typeof input.patch.providerKey === "string") {
    if (input.patch.providerKey) {
      const provider = await store.getOne<EmailProviderRow>("email_providers", { provider_key: input.patch.providerKey });
      if (!provider) throw new AppError("VALIDATION_ERROR", "Select a valid provider.", 400);
    }
    patch.provider_key = input.patch.providerKey || null;
  }
  if (typeof input.patch.displayName === "string" && input.patch.displayName.trim()) patch.display_name = input.patch.displayName.trim();
  if (typeof input.patch.description === "string" || input.patch.description === null) patch.description = input.patch.description;
  if (typeof input.patch.fromName === "string" && input.patch.fromName.trim()) patch.from_name = input.patch.fromName.trim();
  if (typeof input.patch.fromEmail === "string") {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.patch.fromEmail.trim())) throw new AppError("VALIDATION_ERROR", "Enter a valid from email.", 400);
    patch.from_email = input.patch.fromEmail.trim();
  }
  if (typeof input.patch.replyToEmail === "string" || input.patch.replyToEmail === null) {
    const reply = typeof input.patch.replyToEmail === "string" ? input.patch.replyToEmail.trim() : null;
    if (reply && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reply)) throw new AppError("VALIDATION_ERROR", "Enter a valid reply-to email.", 400);
    patch.reply_to_email = reply;
  }
  for (const [apiKey, column, min, max] of [
    ["rateLimitPerUserHour", "rate_limit_per_user_hour", 0, 100000],
    ["rateLimitPerUserDay", "rate_limit_per_user_day", 0, 1000000],
    ["rateLimitPerOrgDay", "rate_limit_per_org_day", 0, 10000000],
    ["rateLimitGlobalDay", "rate_limit_global_day", 0, 100000000],
    ["delaySeconds", "delay_seconds", 0, 604800],
    ["dedupWindowSeconds", "dedup_window_seconds", 0, 2592000],
  ] as const) {
    const value = input.patch[apiKey];
    if (typeof value === "number" && Number.isFinite(value)) patch[column] = Math.min(max, Math.max(min, Math.trunc(value)));
  }
  if (typeof input.patch.optOutPolicy === "string") {
    if (!["never", "security", "optional", "marketing"].includes(input.patch.optOutPolicy)) throw new AppError("VALIDATION_ERROR", "Invalid opt-out policy.", 400);
    patch.opt_out_policy = input.patch.optOutPolicy;
  }
  if (typeof input.patch.openTracking === "boolean") patch.open_tracking = input.patch.openTracking;
  if (typeof input.patch.clickTracking === "boolean") patch.click_tracking = input.patch.clickTracking;
  const updated = (await store.updateRows("email_categories", { id: category.id }, patch))[0] ?? category;
  await audit({ auth: input.auth, action: "admin.email.category_updated", resourceType: "email_category", resourceId: category.id, metadata: { categoryKey: category.category_key, fields: Object.keys(patch).filter((key) => key !== "updated_at") } });
  return { category: updated };
}

export async function updateEmailRoutingAdmin(input: { auth: AuthContext; items: Array<{ categoryKey: string; providerKey: string | null }> }): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const updated: Array<Record<string, unknown>> = [];
  for (const item of input.items) {
    const category = await store.getOne<EmailCategoryRow>("email_categories", { category_key: item.categoryKey });
    if (!category) throw new AppError("NOT_FOUND", `Category ${item.categoryKey} not found.`, 404);
    if (item.providerKey) {
      const provider = await store.getOne<EmailProviderRow>("email_providers", { provider_key: item.providerKey });
      if (!provider) throw new AppError("VALIDATION_ERROR", `Provider ${item.providerKey} not found.`, 400);
    }
    const row = (await store.updateRows("email_categories", { id: category.id }, { provider_key: item.providerKey || null, updated_at: nowIso() }))[0] ?? category;
    updated.push({ categoryKey: item.categoryKey, providerKey: item.providerKey });
    void row;
  }
  await audit({ auth: input.auth, action: "admin.email.routing_updated", resourceType: "email_routing", resourceId: null, metadata: { categories: input.items.map((item) => item.categoryKey) } });
  return { updated };
}

export async function listAutomationRulesAdmin(): Promise<Array<Record<string, unknown>>> {
  await ensureEmailSeed();
  const store = getStore();
  const rules = await store.list<AutomationRuleRow>("email_automation_rules", {}, { orderBy: "created_at", ascending: false });
  const runs = await store.list<Record<string, unknown>>("email_automation_runs", {}, { orderBy: "started_at", ascending: false, limit: 200 });
  return rules.map((rule) => ({ ...rule, runsCount: runs.filter((run) => run.rule_id === rule.id).length, lastRunAt: runs.find((run) => run.rule_id === rule.id)?.started_at ?? null }));
}

export async function createAutomationRuleAdmin(input: { auth: AuthContext; ruleKey: string; displayName: string; description?: string | null; triggerEventKey: string; conditions: Record<string, unknown>; actions: AutomationAction[]; isEnabled?: boolean; testMode?: boolean }): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const key = input.ruleKey.trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,100}$/i.test(key)) throw new AppError("VALIDATION_ERROR", "Rule key must use letters, numbers, dots, dashes or underscores.", 400);
  if (!input.triggerEventKey.trim() || !Array.isArray(input.actions) || input.actions.length === 0) throw new AppError("VALIDATION_ERROR", "Trigger event and at least one action are required.", 400);
  const existing = await store.getOne<AutomationRuleRow>("email_automation_rules", { rule_key: key });
  if (existing) throw new AppError("CONFLICT", "An automation rule with this key already exists.", 409);
  const now = nowIso();
  const rule = await store.insertRow("email_automation_rules", {
    rule_key: key,
    display_name: input.displayName.trim(),
    description: input.description ?? null,
    trigger_event_key: canonicalEmailEventKey(input.triggerEventKey.trim()),
    conditions: input.conditions ?? {},
    actions: input.actions,
    is_enabled: Boolean(input.isEnabled),
    test_mode: Boolean(input.testMode),
    created_by: input.auth.userId,
    created_at: now,
    updated_at: now,
  }) as unknown as AutomationRuleRow;
  await audit({ auth: input.auth, action: "admin.email.automation_rule_created", resourceType: "email_automation_rule", resourceId: rule.id, metadata: { ruleKey: rule.rule_key, triggerEventKey: rule.trigger_event_key } });
  return { rule };
}

export async function getAutomationRuleAdmin(ruleId: string): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const rule = await store.getOne<AutomationRuleRow>("email_automation_rules", { id: ruleId });
  if (!rule) throw new AppError("NOT_FOUND", "Automation rule not found.", 404);
  const runs = await store.list<Record<string, unknown>>("email_automation_runs", { rule_id: rule.id }, { orderBy: "started_at", ascending: false, limit: 50 });
  const templates = await store.list<EmailTemplateRow>("email_templates", { status: "active" }, { orderBy: "template_key", ascending: true });
  return { rule, runs, templates: templates.map((template) => ({ templateKey: template.template_key, name: template.name, categoryKey: template.category_key })) };
}

export async function updateAutomationRuleAdmin(input: { auth: AuthContext; ruleId: string; patch: Record<string, unknown> }): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const rule = await store.getOne<AutomationRuleRow>("email_automation_rules", { id: input.ruleId });
  if (!rule) throw new AppError("NOT_FOUND", "Automation rule not found.", 404);
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (typeof input.patch.displayName === "string" && input.patch.displayName.trim()) patch.display_name = input.patch.displayName.trim();
  if (typeof input.patch.description === "string" || input.patch.description === null) patch.description = input.patch.description;
  if (typeof input.patch.triggerEventKey === "string" && input.patch.triggerEventKey.trim()) patch.trigger_event_key = canonicalEmailEventKey(input.patch.triggerEventKey.trim());
  if (input.patch.conditions && typeof input.patch.conditions === "object") patch.conditions = input.patch.conditions;
  if (Array.isArray(input.patch.actions)) patch.actions = input.patch.actions;
  if (typeof input.patch.isEnabled === "boolean") patch.is_enabled = input.patch.isEnabled;
  if (typeof input.patch.testMode === "boolean") patch.test_mode = input.patch.testMode;
  const updated = (await store.updateRows("email_automation_rules", { id: rule.id }, patch))[0] as unknown as AutomationRuleRow;
  await audit({ auth: input.auth, action: "admin.email.automation_rule_updated", resourceType: "email_automation_rule", resourceId: rule.id, metadata: { ruleKey: rule.rule_key, fields: Object.keys(patch).filter((key) => key !== "updated_at") } });
  return { rule: updated };
}

export async function testAutomationRuleAdmin(input: { auth: AuthContext; ruleId?: string | null; rule?: Partial<AutomationRuleRow> | null; testData: Record<string, unknown> }): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  let rule = input.rule ?? null;
  if (input.ruleId) {
    const found = await store.getOne<AutomationRuleRow>("email_automation_rules", { id: input.ruleId });
    if (!found) throw new AppError("NOT_FOUND", "Automation rule not found.", 404);
    rule = found;
  }
  if (!rule || !Array.isArray(rule.actions)) throw new AppError("VALIDATION_ERROR", "Rule actions are required.", 400);
  const result = simulateAutomationRule({ actions: rule.actions }, { ...input.testData, eventKey: input.testData.eventKey ?? rule.trigger_event_key });
  await audit({ auth: input.auth, action: "admin.email.automation_rule_tested", resourceType: "email_automation_rule", resourceId: input.ruleId ?? null, metadata: { matchedActions: result.matchedActions.length, waits: result.waits, stopped: result.stopped } });
  return { result };
}

export async function listEmailQueueAdmin(filters: { status?: string; limit?: number } = {}): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const rows = await store.list<EmailOutboxRow>("email_outbox", {}, { orderBy: "created_at", ascending: false, limit: Math.min(500, Math.max(1, filters.limit ?? 200)) });
  const filtered = filters.status ? rows.filter((row) => row.status === filters.status) : rows;
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  return { counts, items: filtered.map((row) => ({ ...cleanRow(row as unknown as Record<string, unknown>), recipientMasked: maskEmail(row.recipient_email) })) };
}

export async function listEmailDlqAdmin(): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const rows = await store.list<EmailOutboxRow>("email_outbox", {}, { orderBy: "created_at", ascending: false, limit: 1000 });
  const items = rows.filter((row) => ["dead", "failed", "skipped"].includes(String(row.status)));
  return { items: items.map((row) => ({ ...cleanRow(row as unknown as Record<string, unknown>), recipientMasked: maskEmail(row.recipient_email) })) };
}

export async function retryDlqItemAdmin(input: { auth: AuthContext; outboxId: string; reason: string; processNow?: boolean | undefined }): Promise<Record<string, unknown>> {
  if (!input.reason || input.reason.trim().length < 4) throw new AppError("VALIDATION_ERROR", "A reason is required to retry dead-letter email.", 400);
  const requeued = await requeueDeadLetter({ outboxId: input.outboxId });
  let result: Record<string, unknown> | null = null;
  if (input.processNow !== false) result = (await processEmailOutboxById(requeued.id)) as unknown as Record<string, unknown>;
  await audit({ auth: input.auth, action: "admin.email.dlq_retried", resourceType: "email_outbox", resourceId: requeued.id, metadata: { reason: input.reason.trim().slice(0, 300), status: result?.status ?? "pending" } });
  return { outbox: cleanRow(requeued as unknown as Record<string, unknown>), result };
}

export async function cancelEmailQueueItemAdmin(input: { auth: AuthContext; outboxId: string; reason: string }): Promise<Record<string, unknown>> {
  if (!input.reason || input.reason.trim().length < 4) throw new AppError("VALIDATION_ERROR", "A reason is required to cancel a queued email.", 400);
  const cancelled = await cancelQueuedEmail({ outboxId: input.outboxId });
  await audit({ auth: input.auth, action: "admin.email.queue_cancelled", resourceType: "email_outbox", resourceId: cancelled.id, metadata: { reason: input.reason.trim().slice(0, 300) } });
  return { outbox: cleanRow(cancelled as unknown as Record<string, unknown>) };
}

export async function listEmailLogsAdmin(filters: { status?: string; categoryKey?: string; providerKey?: string; search?: string; limit?: number } = {}): Promise<Array<Record<string, unknown>>> {
  await ensureEmailSeed();
  const store = getStore();
  const rows = await store.list<EmailMessageRow>("email_messages", {}, { orderBy: "created_at", ascending: false, limit: 1000 });
  const filtered = rows.filter((row) => {
    if (filters.status && row.status !== filters.status) return false;
    if (filters.categoryKey && row.category_key !== filters.categoryKey) return false;
    if (filters.providerKey && row.provider_key !== filters.providerKey) return false;
    if (filters.search) {
      const needle = filters.search.toLowerCase();
      if (!String(row.template_key).toLowerCase().includes(needle) && !String(row.subject).toLowerCase().includes(needle) && !String(row.recipient_email).toLowerCase().includes(needle)) return false;
    }
    return true;
  }).slice(0, Math.min(500, filters.limit ?? 200));
  return filtered.map((row) => ({
    id: row.id,
    outboxId: row.outbox_id ?? null,
    orgId: row.org_id ?? null,
    userId: row.user_id ?? null,
    recipientMasked: maskEmail(row.recipient_email),
    templateKey: row.template_key,
    templateVersion: row.template_version,
    subject: row.subject,
    categoryKey: row.category_key,
    providerKey: row.provider_key,
    providerMessageId: row.provider_message_id ?? null,
    status: row.status,
    sentAt: row.sent_at ?? null,
    deliveredAt: row.delivered_at ?? null,
    bouncedAt: row.bounced_at ?? null,
    bounceType: row.bounce_type ?? null,
    complainedAt: row.complained_at ?? null,
    openedAt: row.opened_at ?? null,
    clickedAt: row.first_clicked_at ?? null,
    unsubscribedAt: row.unsubscribed_at ?? null,
    createdAt: row.created_at ?? null,
  }));
}

export async function listSenderDomainsAdmin(): Promise<Array<Record<string, unknown>>> {
  await ensureEmailSeed();
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("email_sender_domains", {}, { orderBy: "created_at", ascending: false });
  return rows.map(publicSenderDomainView);
}

export async function createSenderDomainAdmin(input: { auth: AuthContext; domain: string; providerKey: string }): Promise<Record<string, unknown>> {
  const row = await createSenderDomain({ domain: input.domain, providerKey: input.providerKey });
  await audit({ auth: input.auth, action: "admin.email.sender_domain_added", resourceType: "email_sender_domain", resourceId: String(row.id), metadata: { domain: String(row.domain), providerKey: input.providerKey } });
  return { domain: row };
}

export async function verifySenderDomainAdmin(input: { auth: AuthContext; domainId: string }): Promise<Record<string, unknown>> {
  const row = await verifySenderDomain({ domainId: input.domainId });
  await audit({ auth: input.auth, action: "admin.email.sender_domain_verified", resourceType: "email_sender_domain", resourceId: input.domainId, metadata: { domain: String(row.domain), verificationStatus: String(row.verificationStatus) } });
  return { domain: row };
}

export async function getEmailComplianceAdmin(): Promise<Record<string, unknown>> {
  return { ...(await getEmailComplianceSettings()) };
}

export async function updateEmailComplianceAdmin(input: { auth: AuthContext; settings: Record<string, unknown> }): Promise<Record<string, unknown>> {
  const store = getStore();
  const current = await getEmailComplianceSettings(store);
  const next = {
    company_name: typeof input.settings.company_name === "string" && input.settings.company_name.trim() ? input.settings.company_name.trim() : current.company_name,
    company_legal_name: typeof input.settings.company_legal_name === "string" && input.settings.company_legal_name.trim() ? input.settings.company_legal_name.trim() : current.company_legal_name,
    company_address: typeof input.settings.company_address === "string" && input.settings.company_address.trim() ? input.settings.company_address.trim() : current.company_address,
    physical_address: typeof input.settings.physical_address === "string" && input.settings.physical_address.trim() ? input.settings.physical_address.trim() : current.physical_address,
    support_email: typeof input.settings.support_email === "string" && input.settings.support_email.trim() ? input.settings.support_email.trim() : current.support_email,
    platform_url: typeof input.settings.platform_url === "string" && input.settings.platform_url.trim() ? input.settings.platform_url.trim().replace(/\/$/, "") : current.platform_url,
  };
  const existing = await store.getOne<Record<string, unknown>>("system_settings", { key: "email.compliance" });
  if (existing) await store.updateRows("system_settings", { id: existing.id }, { value: next, updated_by: input.auth.userId, updated_at: nowIso() });
  else await store.insertRow("system_settings", { key: "email.compliance", value: next, description: "Email compliance and company footer settings", updated_by: input.auth.userId, created_at: nowIso(), updated_at: nowIso() });
  await audit({ auth: input.auth, action: "admin.email.compliance_updated", resourceType: "email_compliance", resourceId: "email.compliance", metadata: { fields: Object.keys(next) } });
  return next;
}

export async function listEmailPreferencesAdmin(): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const profiles = await store.list<Record<string, unknown>>("profiles", {}, { orderBy: "created_at", ascending: false, limit: 100 });
  const rows = await store.list<Record<string, unknown>>("user_email_preferences", {}, { orderBy: "updated_at", ascending: false, limit: 200 });
  const users = [];
  for (const profile of profiles) {
    const userId = String(profile.id);
    const prefs = await getUserEmailPreferences(userId, store);
    users.push({ userId, emailMasked: maskEmail(profile.email), displayName: profile.display_name ?? null, preferences: prefs });
  }
  return {
    defaults: { transactional: true, security: true, lifecycle: true, product_updates: true, billing_reminders: true, usage_digests: true, marketing: false, surveys: true, digest_frequency: "weekly" },
    storedOverrides: rows.length,
    users,
  };
}

export async function getEmailAnalyticsAdmin(filters: { from?: string; to?: string; categoryKey?: string; providerKey?: string } = {}): Promise<Record<string, unknown>> {
  await ensureEmailSeed();
  const store = getStore();
  const [summary, rollups, providers, categories] = await Promise.all([
    getEmailAnalyticsSummary({ store, ...filters }),
    store.list<Record<string, unknown>>("email_analytics_daily", {}, { orderBy: "date", ascending: false, limit: 120 }),
    store.list<EmailProviderRow>("email_providers", {}, { orderBy: "created_at", ascending: true }),
    store.list<EmailCategoryRow>("email_categories", {}, { orderBy: "category_key", ascending: true }),
  ]);
  return {
    ...summary,
    rollups,
    providers: providers.map((provider) => ({ providerKey: provider.provider_key, displayName: provider.display_name, isEnabled: provider.is_enabled, healthStatus: provider.health_status ?? "unknown", lastHealthCheckAt: provider.last_health_check_at ?? null })),
    categories: categories.map((category) => ({ categoryKey: category.category_key, displayName: category.display_name })),
  };
}

export async function runEmailAnalyticsRollupAdmin(input: { auth: AuthContext; date?: string }): Promise<Record<string, unknown>> {
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const rows = await rollupDaily({ date });
  await rollupEmailAnalytics({ date }).catch(() => undefined);
  await audit({ auth: input.auth, action: "admin.email.analytics_rollup", resourceType: "email_analytics", resourceId: date, metadata: { rowCount: rows.length } });
  return { date, rows };
}

export async function getEmailMessagePreviewAdmin(messageId: string): Promise<Record<string, unknown>> {
  const store = getStore();
  const message = await store.getOne<EmailMessageRow>("email_messages", { id: messageId });
  if (!message) throw new AppError("NOT_FOUND", "Email message not found.", 404);
  const events = await store.list<Record<string, unknown>>("email_events", { message_id: message.id }, { orderBy: "occurred_at", ascending: false, limit: 100 });
  return { message: { ...message, recipient_email: maskEmail(message.recipient_email) }, events };
}

export { resolveEmailTemplate };
export type { EmailPreferences };
