import { readEnv } from "@getlayers/shared/env";
import type { CompanyBillingSettings, InvoiceRecord } from "@getlayers/invoicing";
import { sendEmail } from "@getlayers/email-core/compat";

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

function appUrl(): string {
  return (readEnv("NEXT_PUBLIC_PLATFORM_URL") || readEnv("NEXT_PUBLIC_APP_URL") || "http://localhost:3000").replace(/\/$/, "");
}

function formatInr(value: unknown): string {
  const amount = Number(value ?? 0);
  return `INR ${Number.isFinite(amount) ? amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0.00"}`;
}

/**
 * Compatibility shim: every legacy transactional email now enters the email
 * outbox/event bus through the core compatibility sendEmail() API. Existing
 * call sites keep their signatures and demo-mode behaviour.
 */
export async function sendTransactionalEmail(
  input: TransactionalEmailInput,
  _options: { fetchImpl?: typeof fetch; webhookUrl?: string | null; webhookToken?: string | null; demoAllowed?: boolean } = {},
): Promise<TransactionalEmailResult> {
  const result = await sendEmail({
    to: input.to,
    subject: input.subject,
    html: input.html,
    text: input.text,
    categoryKey: input.purpose === "invoice" ? "billing" : "auth",
    variables: { ...(input.metadata ?? {}), original_subject: input.subject, original_purpose: input.purpose },
  });
  return { delivered: result.delivered, simulated: result.simulated };
}

export async function deliverBillingVerificationEmail(input: { to: string; code: string; expiresAt: string }): Promise<TransactionalEmailResult> {
  const result = await sendEmail({
    to: input.to,
    templateKey: "auth.otp",
    variables: {
      recipient_name: input.to.split("@")[0] || "there",
      code: input.code,
      expires_at: input.expiresAt,
      app_url: appUrl(),
    },
    categoryKey: "auth",
  });
  return { delivered: result.delivered, simulated: result.simulated };
}

export async function deliverInvoiceEmail(input: {
  invoice: InvoiceRecord;
  settings?: CompanyBillingSettings | null;
  downloadUrl?: string | null;
}): Promise<void> {
  const recipient = input.invoice.buyer_email;
  if (!recipient) throw new Error("Invoice has no billing email on file.");
  const sellerName = input.settings?.legal_name ?? input.invoice.seller_name ?? "ABHIBHIDEVELOPER Studio";
  const invoiceDate = new Date(input.invoice.issued_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" });
  await sendEmail({
    to: recipient,
    templateKey: "billing.invoice_issued",
    categoryKey: "billing",
    orgId: input.invoice.org_id,
    recipientName: input.invoice.buyer_contact_name || input.invoice.buyer_name || "there",
    idempotencyKey: `billing.invoice_issued:${input.invoice.id}`,
    variables: {
      recipient_name: input.invoice.buyer_contact_name || input.invoice.buyer_name || "there",
      invoice_number: input.invoice.invoice_number,
      invoice_date: invoiceDate,
      amount_due: formatInr(input.invoice.total_amount),
      amount_paid: formatInr(input.invoice.total_amount),
      invoice_status: input.invoice.status === "void" ? "Void" : "Paid",
      invoice_url: `${appUrl()}/dashboard/invoices/${input.invoice.id}`,
      download_url: input.downloadUrl ?? `${appUrl()}/dashboard/invoices/${input.invoice.id}`,
      cta_url: `${appUrl()}/dashboard/invoices/${input.invoice.id}`,
      seller_name: sellerName,
      seller_email: input.invoice.seller_email ?? input.settings?.support_email ?? "",
      company_name: sellerName,
      company_legal_name: sellerName,
      company_address: [input.settings?.address_line1, input.settings?.city, input.settings?.state, input.settings?.postal_code].filter(Boolean).join(", ") || "India",
    },
    processNow: true,
  });
}
