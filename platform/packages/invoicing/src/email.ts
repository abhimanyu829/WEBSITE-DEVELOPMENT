import type { InvoiceRecord } from "./types";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatInr(value: unknown): string {
  const amount = Number(value ?? 0);
  return `INR ${Number.isFinite(amount) ? amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0.00"}`;
}

export interface InvoiceEmailContent {
  subject: string;
  text: string;
  html: string;
}

/** Builds the customer-facing invoice email. PII is only placed in the recipient email, never logs. */
export function buildInvoiceEmail(input: {
  invoice: InvoiceRecord;
  appUrl: string;
  downloadUrl?: string | null;
  sellerName?: string | null;
}): InvoiceEmailContent {
  const { invoice } = input;
  const seller = input.sellerName || invoice.seller_name || "ABHIBHIDEVELOPER Studio";
  const invoiceUrl = `${input.appUrl.replace(/\/$/, "")}/dashboard/invoices/${invoice.id}`;
  const subject = `Invoice ${invoice.invoice_number} from ${seller}`;
  const text = [
    `Hello ${invoice.buyer_contact_name || invoice.buyer_name || "there"},`,
    "",
    `Thank you for your payment. Your tax invoice ${invoice.invoice_number} is ready.`,
    "",
    `Invoice number: ${invoice.invoice_number}`,
    `Issue date: ${new Date(invoice.issued_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}`,
    `Amount paid: ${formatInr(invoice.total_amount)}`,
    `Amount in words: ${invoice.amount_in_words}`,
    "",
    `View your invoice: ${invoiceUrl}`,
    ...(input.downloadUrl ? [`Download PDF (15-minute link): ${input.downloadUrl}`] : []),
    "",
    `Regards,`,
    seller,
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#111;line-height:1.5">
<p>Hello ${escapeHtml(invoice.buyer_contact_name || invoice.buyer_name || "there")},</p>
<p>Thank you for your payment. Your tax invoice <strong>${escapeHtml(invoice.invoice_number)}</strong> is ready.</p>
<table style="border-collapse:collapse;margin:12px 0">
<tr><td style="padding:4px 12px 4px 0;color:#555">Invoice number</td><td style="padding:4px 0"><strong>${escapeHtml(invoice.invoice_number)}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#555">Issue date</td><td style="padding:4px 0">${escapeHtml(new Date(invoice.issued_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }))}</td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#555">Amount paid</td><td style="padding:4px 0"><strong>${escapeHtml(formatInr(invoice.total_amount))}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#555">Amount in words</td><td style="padding:4px 0">${escapeHtml(invoice.amount_in_words)}</td></tr>
</table>
<p><a href="${escapeHtml(invoiceUrl)}">View your invoice</a></p>
${input.downloadUrl ? `<p><a href="${escapeHtml(input.downloadUrl)}">Download PDF</a> (link expires in 15 minutes)</p>` : ""}
<p>Regards,<br/>${escapeHtml(seller)}</p>
</body></html>`;
  return { subject, text, html };
}

/** Verification email body for the 6-character billing email code. */
export function buildBillingVerificationEmail(input: { code: string; expiresAt: string; appUrl?: string }): InvoiceEmailContent {
  const minutes = 10;
  const subject = "Your billing email verification code";
  const text = [
    `Your billing email verification code is: ${input.code}`,
    "",
    `This code expires in ${minutes} minutes (at ${input.expiresAt}).`,
    "If you did not request this code, you can safely ignore this email.",
    "",
    input.appUrl ? `Manage your billing profile: ${input.appUrl.replace(/\/$/, "")}/dashboard/billing-profile` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#111;line-height:1.5">
<p>Your billing email verification code is:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:12px 0">${escapeHtml(input.code)}</p>
<p>This code expires in ${minutes} minutes. If you did not request this code, you can safely ignore this email.</p>
${input.appUrl ? `<p><a href="${escapeHtml(input.appUrl.replace(/\/$/, ""))}/dashboard/billing-profile">Manage your billing profile</a></p>` : ""}
</body></html>`;
  return { subject, text, html };
}
