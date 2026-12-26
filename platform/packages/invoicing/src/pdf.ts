import type { InvoiceLineItemRecord, InvoiceRecord } from "./types";

export interface PdfTextLine {
  text: string;
  size?: number;
  bold?: boolean;
  gapBefore?: number;
}

function pdfSafeText(value: unknown): string {
  return String(value ?? "")
    .replace(/₹/g, "Rs.")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x20-\x7E]/g, " ")
    .slice(0, 400);
}

function escapePdfString(value: string): string {
  return pdfSafeText(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function streamBytes(content: string): number {
  return Buffer.byteLength(content, "latin1");
}

/**
 * Builds a valid dependency-free PDF document from styled text lines.
 * Supports pagination with Helvetica / Helvetica-Bold base-14 fonts.
 */
export function buildTextPdf(lines: PdfTextLine[]): Uint8Array {
  const pageWidth = 595;
  const pageHeight = 842;
  const marginX = 46;
  const topY = 796;
  const bottomY = 48;
  const pages: Array<Array<{ text: string; size: number; bold: boolean; x: number; y: number }>> = [];
  let current: Array<{ text: string; size: number; bold: boolean; x: number; y: number }> = [];
  let y = topY;
  for (const line of lines) {
    const size = line.size ?? 10;
    const gap = line.gapBefore ?? 0;
    const advance = size * 1.45 + gap;
    if (y - advance < bottomY && current.length > 0) {
      pages.push(current);
      current = [];
      y = topY;
    } else {
      y -= gap;
    }
    y -= size * 1.45;
    current.push({ text: pdfSafeText(line.text), size, bold: Boolean(line.bold), x: marginX, y });
  }
  if (current.length > 0) pages.push(current);
  if (pages.length === 0) pages.push([]);

  const fontRegularId = 3;
  const fontBoldId = 4;
  const firstPageId = 5;
  const pageIds = pages.map((_, index) => firstPageId + index * 2);
  const objects: string[] = [];
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  pages.forEach((page, index) => {
    const pageId = firstPageId + index * 2;
    const contentId = pageId + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    const commands = page
      .map((line) => {
        const font = line.bold ? "F2" : "F1";
        return `BT /${font} ${line.size} Tf 1 0 0 1 ${line.x} ${line.y.toFixed(2)} Tm (${escapePdfString(line.text)}) Tj ET`;
      })
      .join("\n");
    const content = `${commands}\n`;
    objects.push(`<< /Length ${streamBytes(content)} >>\nstream\n${content}endstream`);
  });

  const chunks: string[] = [];
  let byteLength = 0;
  const append = (chunk: string): void => {
    chunks.push(chunk);
    byteLength += streamBytes(chunk);
  };
  append("%PDF-1.4\n");
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(byteLength);
    append(`${index + 1} 0 obj\n${body}\nendobj\n`);
  });
  const xrefOffset = byteLength;
  append(`xref\n0 ${objects.length + 1}\n`);
  append("0000000000 65535 f \n");
  for (const offset of offsets) append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  append(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return new Uint8Array(Buffer.from(chunks.join(""), "latin1"));
}

function formatMoney(value: unknown, currency = "INR"): string {
  const amount = Number(value ?? 0);
  const formatted = Number.isFinite(amount) ? amount.toFixed(2) : "0.00";
  return `${currency} ${formatted}`;
}

function pad(value: string, width: number): string {
  return value.length > width ? value.slice(0, Math.max(0, width - 1)) + " " : value.padEnd(width, " ");
}

function formatDate(value: unknown): string {
  if (!value) return "-";
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

function sellerAddressLines(invoice: InvoiceRecord): string[] {
  const parts = [
    invoice.seller_address,
    [invoice.seller_city, invoice.seller_state, invoice.seller_postal_code].filter(Boolean).join(", "),
    invoice.seller_country,
  ].filter((value) => Boolean(value && String(value).trim()));
  return parts.map((value) => String(value));
}

function buyerAddressLines(invoice: InvoiceRecord): string[] {
  const parts = [
    invoice.buyer_address,
    [invoice.buyer_city, invoice.buyer_state, invoice.buyer_postal_code].filter(Boolean).join(", "),
    invoice.buyer_country,
  ].filter((value) => Boolean(value && String(value).trim()));
  return parts.map((value) => String(value));
}

export interface RenderInvoicePdfInput {
  invoice: InvoiceRecord;
  items: InvoiceLineItemRecord[];
  sellerLegalName?: string | null;
  supportEmail?: string | null;
  invoiceTerms?: string | null;
  invoiceFooter?: string | null;
}

/** Renders a complete, printable GST tax invoice PDF (A4, text-based). */
export function renderInvoicePdf(input: RenderInvoicePdfInput): Uint8Array {
  const { invoice, items } = input;
  const lines: PdfTextLine[] = [];
  const push = (text: string, options: Omit<PdfTextLine, "text"> = {}): void => {
    lines.push({ text, ...options });
  };
  const isVoid = invoice.status === "void" || invoice.status === "refunded";

  push(input.sellerLegalName || invoice.seller_name || "ABHIBHIDEVELOPER Studio", { size: 16, bold: true });
  for (const line of sellerAddressLines(invoice)) push(line, { size: 9 });
  const sellerTax: string[] = [];
  if (invoice.seller_gstin) sellerTax.push(`GSTIN: ${invoice.seller_gstin}`);
  if (invoice.seller_pan) sellerTax.push(`PAN: ${invoice.seller_pan}`);
  if (invoice.seller_email) sellerTax.push(`Email: ${invoice.seller_email}`);
  if (invoice.seller_phone) sellerTax.push(`Phone: ${invoice.seller_phone}`);
  if (sellerTax.length > 0) push(sellerTax.join("   "), { size: 9 });
  push("", { size: 6 });
  push(isVoid ? `TAX INVOICE (${String(invoice.status).toUpperCase()})` : "TAX INVOICE", { size: 14, bold: true });
  push("", { size: 4 });
  push(`Invoice No: ${invoice.invoice_number}      Invoice Date: ${formatDate(invoice.issued_at)}`, { size: 10, bold: true });
  push(
    `Financial Year: ${invoice.financial_year}      Place of Supply: ${invoice.place_of_supply || "-"}      Tax Type: ${invoice.tax_type}      Status: ${invoice.status}`,
    { size: 9 },
  );
  if (invoice.razorpay_payment_id) push(`Payment Reference: ${invoice.razorpay_payment_id}`, { size: 9 });
  push("", { size: 6 });

  push("Bill To", { size: 11, bold: true });
  push(invoice.buyer_name || invoice.buyer_contact_name || "Customer", { size: 10, bold: true });
  if (invoice.buyer_contact_name && invoice.buyer_contact_name !== invoice.buyer_name) push(`Attn: ${invoice.buyer_contact_name}`, { size: 9 });
  for (const line of buyerAddressLines(invoice)) push(line, { size: 9 });
  const buyerTax: string[] = [];
  if (invoice.buyer_gstin) buyerTax.push(`GSTIN/Tax ID: ${invoice.buyer_gstin}`);
  if (invoice.buyer_email) buyerTax.push(`Email: ${invoice.buyer_email}`);
  if (invoice.buyer_phone) buyerTax.push(`Phone: ${invoice.buyer_phone}`);
  if (buyerTax.length > 0) push(buyerTax.join("   "), { size: 9 });
  push("", { size: 6 });

  // Column layout within 503pt printable width.
  const colWidths = [206, 48, 34, 62, 66, 87];
  const headerCells = ["Description", "HSN/SAC", "Qty", "Unit Price", "Taxable", "Total"];
  const renderRow = (cells: string[]): string => cells.map((cell, index) => pad(cell, colWidths[index] ?? 60)).join("");
  push(renderRow(headerCells), { size: 9, bold: true });
  push("-".repeat(102), { size: 9 });
  for (const item of items) {
    push(
      renderRow([
        String(item.description ?? ""),
        String(item.hsn_sac_code ?? "-"),
        String(Number(item.quantity ?? 0)),
        formatMoney(item.unit_price, "").trim(),
        Number(item.taxable_amount ?? 0).toFixed(2),
        Number(item.line_total ?? 0).toFixed(2),
      ]),
      { size: 9 },
    );
    const gst = Number(item.gst_rate ?? 0);
    if (gst > 0) {
      const parts = [`  GST ${gst}%`];
      if (Number(item.cgst_amount ?? 0) > 0) parts.push(`CGST ${Number(item.cgst_amount).toFixed(2)}`);
      if (Number(item.sgst_amount ?? 0) > 0) parts.push(`SGST ${Number(item.sgst_amount).toFixed(2)}`);
      if (Number(item.igst_amount ?? 0) > 0) parts.push(`IGST ${Number(item.igst_amount).toFixed(2)}`);
      push(parts.join("   "), { size: 8 });
    }
  }
  push("-".repeat(102), { size: 9 });
  push("", { size: 2 });
  const currency = invoice.currency || "INR";
  push(`Taxable Value: ${formatMoney(invoice.taxable_amount, currency)}`, { size: 9 });
  if (Number(invoice.discount_amount ?? 0) > 0) push(`Discount: ${formatMoney(invoice.discount_amount, currency)}`, { size: 9 });
  if (invoice.tax_type === "export") {
    push("Export of services - zero rated (no GST)", { size: 9 });
  } else if (invoice.tax_type === "intra_state") {
    push(`CGST @ ${Number(invoice.cgst_rate ?? 0)}%: ${formatMoney(invoice.cgst_amount, currency)}`, { size: 9 });
    push(`SGST @ ${Number(invoice.sgst_rate ?? 0)}%: ${formatMoney(invoice.sgst_amount, currency)}`, { size: 9 });
  } else {
    push(`IGST @ ${Number(invoice.igst_rate ?? 0)}%: ${formatMoney(invoice.igst_amount, currency)}`, { size: 9 });
  }
  push(`Total Tax: ${formatMoney(invoice.tax_amount, currency)}`, { size: 9 });
  push(`Round Off: ${formatMoney(invoice.round_off, currency)}`, { size: 9 });
  push(`Grand Total: ${formatMoney(invoice.total_amount, currency)}`, { size: 12, bold: true });
  push(`Amount in Words: ${invoice.amount_in_words}`, { size: 9 });
  push("", { size: 6 });
  if (invoice.status === "void" && invoice.void_reason) push(`Voided: ${formatDate(invoice.voided_at)} - ${invoice.void_reason}`, { size: 9 });
  if (invoice.status === "refunded" && invoice.refund_reason) {
    push(`Refunded: ${formatDate(invoice.refunded_at)} - ${invoice.refund_reason}`, { size: 9 });
  }
  if (input.invoiceTerms) push(input.invoiceTerms, { size: 8 });
  if (input.invoiceFooter) push(input.invoiceFooter, { size: 8 });
  if (input.supportEmail) push(`Support: ${input.supportEmail}`, { size: 8 });

  return buildTextPdf(lines);
}

export function isValidPdfBytes(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes).toString("latin1");
  return text.startsWith("%PDF-1.") && text.includes("startxref") && text.trimEnd().endsWith("%%EOF");
}
