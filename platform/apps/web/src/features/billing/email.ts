import { readEnv } from "@getlayers/shared/env";
import { buildBillingVerificationEmail, buildInvoiceEmail, type CompanyBillingSettings, type InvoiceRecord } from "@getlayers/invoicing";

export interface TransactionalEmailInput {
  to: string;
  subject: string;
  text: string;
  html: string;
  purpose: "billing_verification" | "invoice";
  metadata?: Record<string, string>;
}

export interface TransactionalEmailResult {
  delivered: boolean;
  simulated: boolean;
}

function billingEmailWebhookUrl(): string | undefined {
  return readEnv("BILLING_EMAIL_WEBHOOK_URL") || readEnv("TRANSACTIONAL_EMAIL_WEBHOOK_URL");
}

function billingEmailWebhookToken(): string | undefined {
  return readEnv("BILLING_EMAIL_WEBHOOK_TOKEN") || readEnv("TRANSACTIONAL_EMAIL_WEBHOOK_TOKEN");
}

function isDemoAllowed(): boolean {
  const flag = readEnv("ALLOW_DEMO_MODE")?.toLowerCase();
  if (flag === "true" || flag === "1") return true;
  if (flag === "false" || flag === "0") return false;
  const nodeEnv = readEnv("NODE_ENV")?.toLowerCase();
  return nodeEnv === "development" || nodeEnv === "test";
}

function appUrl(): string {
  return (readEnv("NEXT_PUBLIC_APP_URL") || "http://localhost:3000").replace(/\/$/, "");
}

function fromAddress(): string {
  return readEnv("BILLING_EMAIL_FROM") || readEnv("TRANSACTIONAL_EMAIL_FROM") || "billing@abhibhideveloper.tech";
}

/**
 * Sends a transactional email through the configured provider webhook.
 * When no provider is configured, local/demo mode records a simulated
 * delivery while production fails closed. Recipients and bodies are never
 * written to application logs.
 */
export async function sendTransactionalEmail(
  input: TransactionalEmailInput,
  options: { fetchImpl?: typeof fetch; webhookUrl?: string | null; webhookToken?: string | null; demoAllowed?: boolean } = {},
): Promise<TransactionalEmailResult> {
  const url = options.webhookUrl ?? billingEmailWebhookUrl();
  const token = options.webhookToken ?? billingEmailWebhookToken();
  if (!url || !token) {
    if ((options.demoAllowed ?? isDemoAllowed()) === true) {
      return { delivered: false, simulated: true };
    }
    throw new Error("Transactional email provider is not configured.");
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) throw new Error("Fetch is not available for email delivery.");
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      from: fromAddress(),
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      purpose: input.purpose,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Transactional email provider returned HTTP ${response.status}.`);
  return { delivered: true, simulated: false };
}

export async function deliverBillingVerificationEmail(input: { to: string; code: string; expiresAt: string }): Promise<TransactionalEmailResult> {
  const content = buildBillingVerificationEmail({ code: input.code, expiresAt: input.expiresAt, appUrl: appUrl() });
  return sendTransactionalEmail({
    to: input.to,
    subject: content.subject,
    text: content.text,
    html: content.html,
    purpose: "billing_verification",
  });
}

export async function deliverInvoiceEmail(input: {
  invoice: InvoiceRecord;
  settings?: CompanyBillingSettings | null;
  downloadUrl?: string | null;
}): Promise<void> {
  const recipient = input.invoice.buyer_email;
  if (!recipient) throw new Error("Invoice has no billing email on file.");
  const content = buildInvoiceEmail({
    invoice: input.invoice,
    appUrl: appUrl(),
    downloadUrl: input.downloadUrl ?? null,
    sellerName: input.settings?.legal_name ?? input.invoice.seller_name,
  });
  await sendTransactionalEmail({
    to: recipient,
    subject: content.subject,
    text: content.text,
    html: content.html,
    purpose: "invoice",
    metadata: { invoiceId: input.invoice.id, invoiceNumber: input.invoice.invoice_number },
  });
}
