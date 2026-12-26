import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { getStore, isSupabaseConfigured, nowIso } from "@getlayers/db";
import { createServerClient } from "@getlayers/db/client";
import { AppError, isAppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { env } from "@/lib/env";
import {
  appendInvoiceEvent,
  computeNextRetryAt,
  generateInvoiceForPayment,
  getCompanyBillingSettings,
  listInvoiceEvents,
  listInvoiceLineItems,
  refundInvoice,
  renderInvoicePdf,
  updateCompanyBillingSettings,
  voidInvoice,
  type CompanyBillingSettings,
  type InvoiceEventRecord,
  type InvoiceLineInput,
  type InvoiceLineItemRecord,
  type InvoiceRecord,
  type InvoiceStore,
} from "@getlayers/invoicing";
import { logEvent } from "@/lib/logger";
import { requireApprovedBreakGlass } from "@/features/production-upgrade/break-glass";
import { deliverInvoiceEmail } from "./email";

export const INVOICE_SIGNED_URL_TTL_SECONDS = 900;

function store(): InvoiceStore {
  return getStore() as unknown as InvoiceStore;
}

function appUrl(): string {
  return (readEnv("NEXT_PUBLIC_APP_URL") || "http://localhost:3000").replace(/\/$/, "");
}

function localInvoicesRoot(): string {
  const configured = readEnv("LOCAL_DATA_FILE");
  if (configured) {
    const storeFile = isAbsolute(configured) ? configured : resolve(process.cwd(), configured);
    return join(dirname(storeFile), "invoices");
  }
  return join(process.cwd(), ".data", "invoices");
}

function safeSegment(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) {
    throw new AppError("VALIDATION_ERROR", `Invalid ${label} for invoice storage.`, 400);
  }
  return value;
}

function invoiceObjectPath(orgId: string, invoiceId: string): string {
  return `orgs/${safeSegment(orgId, "workspace id")}/invoices/${safeSegment(invoiceId, "invoice id")}.pdf`;
}

async function putInvoicePdf(orgId: string, invoiceId: string, bytes: Uint8Array): Promise<string> {
  const path = invoiceObjectPath(orgId, invoiceId);
  if (isSupabaseConfigured()) {
    const client = createServerClient();
    const { error } = await client.storage.from("invoices").upload(path, Buffer.from(bytes), {
      upsert: true,
      contentType: "application/pdf",
    });
    if (error) throw new Error(`Invoice PDF storage upload failed: ${error.message}`);
    return path;
  }
  const root = localInvoicesRoot();
  const file = join(root, ...path.split("/"));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return path;
}

async function readLocalInvoicePdf(path: string): Promise<Uint8Array> {
  if (!/^orgs\/[A-Za-z0-9_-]+\/invoices\/[A-Za-z0-9_-]+\.pdf$/.test(path)) {
    throw new AppError("VALIDATION_ERROR", "Invalid invoice storage path.", 400);
  }
  const root = localInvoicesRoot();
  const file = join(root, ...path.split("/"));
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    throw new AppError("NOT_FOUND", "Invoice PDF is not available yet.", 404);
  }
}

function signingSecret(): string {
  const configured = readEnv("PREVIEW_TOKEN_SECRET") || readEnv("CRON_SECRET");
  if (configured) return configured;
  if (env.isDemoMode) return "getlayers-local-invoice-signing-key";
  throw new AppError("INTERNAL_ERROR", "Invoice download signing secret is not configured.", 500);
}

function signLocalDownload(invoiceId: string, expiresEpochSeconds: number): string {
  return createHmac("sha256", signingSecret()).update(`${invoiceId}:${expiresEpochSeconds}`).digest("hex");
}

export async function verifyLocalInvoiceDownloadToken(input: {
  invoiceId: string;
  token: string | null;
  expires: string | null;
  nowMs?: number;
}): Promise<boolean> {
  if (!input.token || !input.expires) return false;
  const expires = Number(input.expires);
  if (!Number.isFinite(expires)) return false;
  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (expires <= nowSeconds) return false;
  const expected = signLocalDownload(input.invoiceId, expires);
  try {
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(input.token, "hex");
    if (a.length === 0 || a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Returns a short-lived (strictly 15 minute) URL for an invoice PDF. */
export async function createInvoiceSignedUrl(input: {
  invoice: Pick<InvoiceRecord, "id" | "org_id" | "pdf_storage_path" | "pdf_status" | "status">;
  nowMs?: number;
}): Promise<{ url: string; expiresAt: string; expiresInSeconds: number; backend: "supabase" | "local" }> {
  const { invoice } = input;
  if (!invoice.pdf_storage_path || invoice.pdf_status !== "generated") {
    throw new AppError("NOT_FOUND", "Invoice PDF is not ready yet. Please retry shortly.", 404, { code: "INVOICE_PDF_NOT_READY" });
  }
  const nowMs = input.nowMs ?? Date.now();
  if (isSupabaseConfigured()) {
    const client = createServerClient();
    const { data, error } = await client.storage
      .from("invoices")
      .createSignedUrl(invoice.pdf_storage_path, INVOICE_SIGNED_URL_TTL_SECONDS);
    if (error || !data?.signedUrl) {
      throw new AppError("NOT_FOUND", "Could not create a signed invoice download link.", 404, { code: "INVOICE_PDF_NOT_READY" });
    }
    return {
      url: data.signedUrl,
      expiresAt: new Date(nowMs + INVOICE_SIGNED_URL_TTL_SECONDS * 1000).toISOString(),
      expiresInSeconds: INVOICE_SIGNED_URL_TTL_SECONDS,
      backend: "supabase",
    };
  }
  const expires = Math.floor(nowMs / 1000) + INVOICE_SIGNED_URL_TTL_SECONDS;
  const token = signLocalDownload(invoice.id, expires);
  const url = `${appUrl()}/api/invoices/${encodeURIComponent(invoice.id)}/pdf?token=${token}&expires=${expires}`;
  return {
    url,
    expiresAt: new Date(expires * 1000).toISOString(),
    expiresInSeconds: INVOICE_SIGNED_URL_TTL_SECONDS,
    backend: "local",
  };
}

export interface PaymentInvoiceInput {
  orgId: string;
  userId?: string | null;
  paymentId: string;
  orderId?: string | null;
  subscriptionId?: string | null;
  paymentKind?: string;
  amountInr: number;
  currency?: string;
  description?: string | null;
  items?: InvoiceLineInput[];
  paidAt?: string | Date | null;
  metadata?: Record<string, unknown>;
}

function errorMessage(error: unknown): string {
  if (isAppError(error)) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

async function updateInvoice(storeRef: InvoiceStore, invoiceId: string, patch: Record<string, unknown>): Promise<InvoiceRecord | null> {
  const rows = await storeRef.updateRows("invoices", { id: invoiceId }, { ...patch, updated_at: nowIso() });
  return (rows[0] as unknown as InvoiceRecord | undefined) ?? null;
}

async function sendInvoiceEmailForInvoice(input: {
  invoice: InvoiceRecord;
  settings: CompanyBillingSettings;
  now: Date;
  actorType?: "system" | "admin" | "user";
  actorUserId?: string | null;
}): Promise<InvoiceRecord> {
  const storeRef = store();
  const { invoice, settings, now } = input;
  if (!invoice.buyer_email) {
    await updateInvoice(storeRef, invoice.id, { email_status: "skipped", email_last_error: "No billing email on file." });
    return { ...invoice, email_status: "skipped" };
  }
  const attempts = Number(invoice.email_attempts ?? 0) + 1;
  try {
    const signed = await createInvoiceSignedUrl({ invoice, nowMs: now.getTime() });
    await deliverInvoiceEmail({ invoice, settings, downloadUrl: signed.url });
    const updated =
      (await updateInvoice(storeRef, invoice.id, {
        email_status: "sent",
        email_sent_at: now.toISOString(),
        email_attempts: attempts,
        email_last_error: null,
        email_next_retry_at: null,
      })) ?? { ...invoice, email_status: "sent" as const };
    await appendInvoiceEvent({
      store: storeRef,
      invoiceId: invoice.id,
      orgId: invoice.org_id,
      eventType: "email_sent",
      actorType: input.actorType ?? "system",
      actorUserId: input.actorUserId ?? null,
      metadata: { attempts },
      now,
    });
    return updated;
  } catch (error) {
    const message = errorMessage(error).slice(0, 300);
    const nextRetryAt = computeNextRetryAt(attempts, now);
    const updated =
      (await updateInvoice(storeRef, invoice.id, {
        email_status: "failed",
        email_attempts: attempts,
        email_last_error: message,
        email_next_retry_at: nextRetryAt,
      })) ?? { ...invoice, email_status: "failed" as const };
    await appendInvoiceEvent({
      store: storeRef,
      invoiceId: invoice.id,
      orgId: invoice.org_id,
      eventType: "email_failed",
      actorType: input.actorType ?? "system",
      actorUserId: input.actorUserId ?? null,
      metadata: { attempts, nextRetryAt },
      now,
    });
    return updated;
  }
}

async function generateInvoicePdfForInvoice(input: {
  invoice: InvoiceRecord;
  items: InvoiceLineItemRecord[];
  settings: CompanyBillingSettings;
  now: Date;
  actorType?: "system" | "admin" | "user";
  actorUserId?: string | null;
}): Promise<{ invoice: InvoiceRecord; ok: boolean }> {
  const storeRef = store();
  const { invoice, items, settings, now } = input;
  const attempts = Number(invoice.pdf_attempts ?? 0) + 1;
  try {
    const bytes = renderInvoicePdf({
      invoice,
      items,
      sellerLegalName: settings.legal_name || invoice.seller_name,
      supportEmail: settings.support_email,
      invoiceTerms: settings.invoice_terms,
      invoiceFooter: settings.invoice_footer,
    });
    const sha256 = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
    const path = await putInvoicePdf(invoice.org_id, invoice.id, bytes);
    const updated =
      (await updateInvoice(storeRef, invoice.id, {
        pdf_storage_path: path,
        pdf_sha256: sha256,
        pdf_status: "generated",
        pdf_generated_at: now.toISOString(),
        pdf_attempts: attempts,
        pdf_last_error: null,
        pdf_next_retry_at: null,
      })) ?? { ...invoice, pdf_storage_path: path, pdf_status: "generated" as const };
    await appendInvoiceEvent({
      store: storeRef,
      invoiceId: invoice.id,
      orgId: invoice.org_id,
      eventType: "pdf_generated",
      actorType: input.actorType ?? "system",
      actorUserId: input.actorUserId ?? null,
      metadata: { attempts, bytes: bytes.byteLength },
      now,
    });
    return { invoice: updated, ok: true };
  } catch (error) {
    const message = errorMessage(error).slice(0, 300);
    const nextRetryAt = computeNextRetryAt(attempts, now);
    const updated =
      (await updateInvoice(storeRef, invoice.id, {
        pdf_status: "failed",
        pdf_attempts: attempts,
        pdf_last_error: message,
        pdf_next_retry_at: nextRetryAt,
      })) ?? { ...invoice, pdf_status: "failed" as const };
    await appendInvoiceEvent({
      store: storeRef,
      invoiceId: invoice.id,
      orgId: invoice.org_id,
      eventType: "pdf_failed",
      actorType: input.actorType ?? "system",
      actorUserId: input.actorUserId ?? null,
      metadata: { attempts, nextRetryAt },
      now,
    });
    return { invoice: updated, ok: false };
  }
}

/** Generates the PDF (if missing) and sends the invoice email (if not yet sent). */
export async function finalizeInvoiceDelivery(input: {
  invoiceId: string;
  sendEmail?: boolean;
  now?: Date;
  actorType?: "system" | "admin" | "user";
  actorUserId?: string | null;
}): Promise<InvoiceRecord> {
  const storeRef = store();
  const now = input.now ?? new Date();
  let invoice = await storeRef.getOne<InvoiceRecord>("invoices", { id: input.invoiceId });
  if (!invoice) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  const items = await listInvoiceLineItems(storeRef, invoice.id);
  const settings = await getCompanyBillingSettings(storeRef);

  if (invoice.pdf_status !== "generated" || !invoice.pdf_storage_path) {
    const pdfResult = await generateInvoicePdfForInvoice({
      invoice,
      items,
      settings,
      now,
      ...(input.actorType ? { actorType: input.actorType } : {}),
      actorUserId: input.actorUserId ?? null,
    });
    invoice = pdfResult.invoice;
    if (!pdfResult.ok) return invoice;
  }
  if (input.sendEmail !== false && invoice.email_status !== "sent" && invoice.email_status !== "skipped" && invoice.status !== "void") {
    invoice = await sendInvoiceEmailForInvoice({
      invoice,
      settings,
      now,
      ...(input.actorType ? { actorType: input.actorType } : {}),
      actorUserId: input.actorUserId ?? null,
    });
  }
  return invoice;
}

/**
 * Webhook-safe invoice hook: issues the invoice and delivers the PDF/email.
 * Never throws so a billing/invoice failure can never fail payment fulfillment.
 */
export async function handlePaymentSuccessInvoice(input: PaymentInvoiceInput): Promise<{ invoiceId: string; created: boolean } | null> {
  try {
    const storeRef = store();
    const result = await generateInvoiceForPayment({
      store: storeRef,
      orgId: input.orgId,
      userId: input.userId ?? null,
      paymentId: input.paymentId,
      orderId: input.orderId ?? null,
      subscriptionId: input.subscriptionId ?? null,
      paymentKind: input.paymentKind ?? "plan",
      amountInr: input.amountInr,
      ...(input.currency ? { currency: input.currency } : {}),
      description: input.description ?? null,
      ...(input.items ? { items: input.items } : {}),
      paidAt: input.paidAt ?? null,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
    const finalized = await finalizeInvoiceDelivery({ invoiceId: result.invoice.id }).catch((error) => {
      logEvent("error", "billing.invoice_delivery_failed", {
        orgId: input.orgId,
        paymentId: input.paymentId,
        invoiceId: result.invoice.id,
        error: errorMessage(error).slice(0, 200),
      });
      return result.invoice;
    });
    return { invoiceId: finalized.id, created: result.created };
  } catch (error) {
    logEvent("error", "billing.invoice_generation_failed", {
      orgId: input.orgId,
      paymentId: input.paymentId,
      error: errorMessage(error).slice(0, 200),
    });
    try {
      await getStore().writeAudit({
        org_id: input.orgId,
        actor_user_id: input.userId ?? null,
        action: "billing.invoice_generation_failed",
        resource_type: "payment",
        resource_id: input.paymentId,
        metadata: { error: errorMessage(error).slice(0, 200) },
      });
    } catch {
      // Audit failures must not fail the webhook hook either.
    }
    return null;
  }
}

export async function listOrgInvoices(orgId: string, limit = 100): Promise<InvoiceRecord[]> {
  return store().list<InvoiceRecord>("invoices", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit });
}

export async function getOrgInvoiceDetail(
  orgId: string,
  invoiceId: string,
): Promise<{ invoice: InvoiceRecord; lineItems: InvoiceLineItemRecord[]; events: InvoiceEventRecord[] } | null> {
  const invoice = await store().getOne<InvoiceRecord>("invoices", { id: invoiceId, org_id: orgId });
  if (!invoice) return null;
  const [lineItems, events] = await Promise.all([listInvoiceLineItems(store(), invoice.id), listInvoiceEvents(store(), invoice.id)]);
  return { invoice, lineItems, events };
}

export async function getInvoiceForDownload(
  orgId: string,
  invoiceId: string,
): Promise<{ invoice: InvoiceRecord; url: string; expiresAt: string; expiresInSeconds: number }> {
  const invoice = await store().getOne<InvoiceRecord>("invoices", { id: invoiceId, org_id: orgId });
  if (!invoice) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  const signed = await createInvoiceSignedUrl({ invoice });
  return { invoice, url: signed.url, expiresAt: signed.expiresAt, expiresInSeconds: signed.expiresInSeconds };
}

export async function readLocalInvoicePdfForRoute(input: {
  orgId: string;
  invoiceId: string;
  token: string | null;
  expires: string | null;
}): Promise<{ bytes: Uint8Array; invoice: InvoiceRecord }> {
  const invoice = await store().getOne<InvoiceRecord>("invoices", { id: input.invoiceId, org_id: input.orgId });
  if (!invoice) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  const valid = await verifyLocalInvoiceDownloadToken({ invoiceId: invoice.id, token: input.token, expires: input.expires });
  if (!valid) throw new AppError("FORBIDDEN", "This invoice download link is invalid or has expired.", 403, { code: "INVOICE_LINK_EXPIRED" });
  if (!invoice.pdf_storage_path) throw new AppError("NOT_FOUND", "Invoice PDF is not ready yet.", 404);
  const bytes = await readLocalInvoicePdf(invoice.pdf_storage_path);
  return { bytes, invoice };
}

async function audit(input: {
  actorUserId: string | null;
  orgId?: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await getStore().writeAudit({
    org_id: input.orgId ?? null,
    actor_user_id: input.actorUserId,
    action: input.action,
    resource_type: input.targetType,
    resource_id: input.targetId,
    metadata: { ...(input.metadata ?? {}), ...(input.reason ? { reason: input.reason } : {}) },
  });
}

// ---------------------------------------------------------------------------
// Admin operations
// ---------------------------------------------------------------------------

export interface AdminInvoiceFilters {
  status?: string | undefined;
  orgId?: string | undefined;
  search?: string | undefined;
  limit?: number | undefined;
}

export async function listInvoicesForAdmin(filters: AdminInvoiceFilters = {}): Promise<InvoiceRecord[]> {
  const filter: Record<string, unknown> = {};
  if (filters.status) filter.status = filters.status;
  if (filters.orgId) filter.org_id = filters.orgId;
  const rows = await store().list<InvoiceRecord>(
    "invoices",
    filter,
    { orderBy: "created_at", ascending: false, limit: Math.min(Math.max(filters.limit ?? 200, 1), 1000) },
  );
  const search = filters.search?.trim().toLowerCase();
  if (!search) return rows;
  return rows.filter((row) =>
    [row.invoice_number, row.razorpay_payment_id, row.org_id, row.buyer_name, row.buyer_email]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(search)),
  );
}

export async function getInvoiceForAdmin(
  invoiceId: string,
): Promise<{ invoice: InvoiceRecord; lineItems: InvoiceLineItemRecord[]; events: InvoiceEventRecord[] } | null> {
  const invoice = await store().getOne<InvoiceRecord>("invoices", { id: invoiceId });
  if (!invoice) return null;
  const [lineItems, events] = await Promise.all([listInvoiceLineItems(store(), invoice.id), listInvoiceEvents(store(), invoice.id)]);
  return { invoice, lineItems, events };
}

export async function adminVoidInvoice(input: {
  invoiceId: string;
  actorUserId: string;
  reason: string;
  breakGlassRequestId: string;
}): Promise<InvoiceRecord> {
  // Service-level enforcement: voiding an issued GST invoice always requires an
  // approved, unexpired, MFA-verified dual-approval break-glass request bound to
  // this invoice and actor. Routes and internal callers cannot bypass it.
  await requireApprovedBreakGlass({
    requestId: input.breakGlassRequestId,
    action: "void invoice",
    targetType: "invoice",
    targetId: input.invoiceId,
    actorUserId: input.actorUserId,
    requiredPermission: "invoices.void",
  });
  const updated = await voidInvoice({
    store: store(),
    invoiceId: input.invoiceId,
    actorUserId: input.actorUserId,
    reason: input.reason,
  });
  await audit({
    actorUserId: input.actorUserId,
    orgId: updated.org_id,
    action: "admin.invoice.voided",
    targetType: "invoice",
    targetId: updated.id,
    reason: input.reason,
    metadata: { invoiceNumber: updated.invoice_number, breakGlassRequestId: input.breakGlassRequestId },
  });
  return updated;
}

export async function adminRefundInvoice(input: {
  invoiceId: string;
  actorUserId: string;
  reason: string;
  breakGlassRequestId: string;
  amount?: number;
}): Promise<InvoiceRecord> {
  await requireApprovedBreakGlass({
    requestId: input.breakGlassRequestId,
    action: "refund invoice",
    targetType: "invoice",
    targetId: input.invoiceId,
    actorUserId: input.actorUserId,
    requiredPermission: "invoices.refund",
  });
  const updated = await refundInvoice({
    store: store(),
    invoiceId: input.invoiceId,
    actorUserId: input.actorUserId,
    reason: input.reason,
    ...(input.amount !== undefined ? { amount: input.amount } : {}),
  });
  await audit({
    actorUserId: input.actorUserId,
    orgId: updated.org_id,
    action: "admin.invoice.refunded",
    targetType: "invoice",
    targetId: updated.id,
    reason: input.reason,
    metadata: {
      invoiceNumber: updated.invoice_number,
      refundAmount: updated.refund_amount ?? null,
      breakGlassRequestId: input.breakGlassRequestId,
    },
  });
  return updated;
}

export async function adminRetryInvoice(input: {
  invoiceId: string;
  actorUserId: string;
  sendEmail?: boolean;
}): Promise<InvoiceRecord> {
  const existing = await store().getOne<InvoiceRecord>("invoices", { id: input.invoiceId });
  if (!existing) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  await appendInvoiceEvent({
    store: store(),
    invoiceId: existing.id,
    orgId: existing.org_id,
    eventType: "retry_requested",
    actorType: "admin",
    actorUserId: input.actorUserId,
    metadata: { sendEmail: input.sendEmail !== false },
  });
  const updated = await finalizeInvoiceDelivery({
    invoiceId: existing.id,
    sendEmail: input.sendEmail !== false,
    actorType: "admin",
    actorUserId: input.actorUserId,
  });
  await audit({
    actorUserId: input.actorUserId,
    orgId: updated.org_id,
    action: "admin.invoice.retried",
    targetType: "invoice",
    targetId: updated.id,
    metadata: { invoiceNumber: updated.invoice_number, pdfStatus: updated.pdf_status ?? null, emailStatus: updated.email_status ?? null },
  });
  return updated;
}

export async function adminResendInvoiceEmail(input: {
  invoiceId: string;
  actorUserId: string;
  reason?: string | null;
}): Promise<{ sent: boolean; invoice: InvoiceRecord }> {
  const existing = await store().getOne<InvoiceRecord>("invoices", { id: input.invoiceId });
  if (!existing) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  // Allow a re-send even when previously sent by clearing the terminal status in-memory and forcing delivery below.
  const settings = await getCompanyBillingSettings(store());
  const now = new Date();
  let record = existing;
  if (record.pdf_status !== "generated" || !record.pdf_storage_path) {
    record = await finalizeInvoiceDelivery({ invoiceId: record.id, sendEmail: false, actorType: "admin", actorUserId: input.actorUserId, now });
    if (record.pdf_status !== "generated") {
      return { sent: false, invoice: record };
    }
  }
  const updated = await sendInvoiceEmailForInvoice({
    invoice: record,
    settings,
    now,
    actorType: "admin",
    actorUserId: input.actorUserId,
  });
  const sent = updated.email_status === "sent";
  if (sent) {
    await appendInvoiceEvent({
      store: store(),
      invoiceId: updated.id,
      orgId: updated.org_id,
      eventType: "resent",
      actorType: "admin",
      actorUserId: input.actorUserId,
      reason: input.reason ?? null,
      metadata: {},
      now,
    });
  }
  await audit({
    actorUserId: input.actorUserId,
    orgId: updated.org_id,
    action: "admin.invoice.emailed",
    targetType: "invoice",
    targetId: updated.id,
    reason: input.reason ?? null,
    metadata: { invoiceNumber: updated.invoice_number, sent },
  });
  return { sent, invoice: updated };
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  const escaped = text.replace(/"/g, '""');
  return /[",\r\n]/.test(escaped) ? `"${escaped}"` : escaped;
}

export async function exportInvoicesCsv(input: {
  actorUserId: string;
  filters?: AdminInvoiceFilters;
}): Promise<{ csv: string; count: number }> {
  const rows = await listInvoicesForAdmin(input.filters ?? {});
  const headers = [
    "invoice_number",
    "status",
    "issued_at",
    "org_id",
    "buyer_name",
    "buyer_gstin",
    "place_of_supply",
    "tax_type",
    "taxable_amount",
    "cgst_amount",
    "sgst_amount",
    "igst_amount",
    "round_off",
    "total_amount",
    "currency",
    "razorpay_payment_id",
  ];
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.invoice_number,
        row.status,
        row.issued_at,
        row.org_id,
        row.buyer_name,
        row.buyer_gstin,
        row.place_of_supply,
        row.tax_type,
        row.taxable_amount,
        row.cgst_amount,
        row.sgst_amount,
        row.igst_amount,
        row.round_off,
        row.total_amount,
        row.currency,
        row.razorpay_payment_id,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  await audit({
    actorUserId: input.actorUserId,
    action: "admin.invoices.exported",
    targetType: "invoice_export",
    targetId: null,
    metadata: { count: rows.length, status: input.filters?.status ?? null },
  });
  return { csv: lines.join("\n"), count: rows.length };
}

export async function adminUpdateCompanyBillingSettings(input: {
  actorUserId: string;
  patch: Record<string, unknown>;
}): Promise<CompanyBillingSettings> {
  const storeRef = store();
  const existing = await getCompanyBillingSettings(storeRef);
  const updated = await updateCompanyBillingSettings({
    store: storeRef,
    patch: input.patch as Partial<CompanyBillingSettings>,
    actorUserId: input.actorUserId,
  });
  const changedKeys = Object.keys(input.patch).filter(
    (key) => JSON.stringify((existing as unknown as Record<string, unknown>)[key] ?? null) !== JSON.stringify((updated as unknown as Record<string, unknown>)[key] ?? null),
  );
  await audit({
    actorUserId: input.actorUserId,
    action: "admin.billing.company_settings_updated",
    targetType: "company_billing_settings",
    targetId: "default",
    metadata: { changedKeys },
  });
  return updated;
}

// ---------------------------------------------------------------------------
// Worker jobs
// ---------------------------------------------------------------------------

export interface InvoiceRetrySummary {
  processed: number;
  pdfRecovered: number;
  emailRecovered: number;
  failed: number;
  skipped: number;
}

/** Worker: retry failed/pending PDF generation and email delivery with exponential backoff. */
export async function retryPendingInvoiceDeliveries(input: { now?: Date; limit?: number; maxAttempts?: number } = {}): Promise<InvoiceRetrySummary> {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const maxAttempts = input.maxAttempts ?? 8;
  const limit = input.limit ?? 25;
  const rows = await store().list<InvoiceRecord>("invoices", {}, { orderBy: "created_at", ascending: true, limit: 5000 });
  const due = rows.filter((invoice) => {
    if (invoice.status === "void") return false;
    const pdfAttempts = Number(invoice.pdf_attempts ?? 0);
    const emailAttempts = Number(invoice.email_attempts ?? 0);
    const pdfDue =
      invoice.pdf_status !== "generated" &&
      pdfAttempts < maxAttempts &&
      (!invoice.pdf_next_retry_at || Date.parse(String(invoice.pdf_next_retry_at)) <= nowMs);
    const emailDue =
      invoice.pdf_status === "generated" &&
      invoice.email_status !== "sent" &&
      invoice.email_status !== "skipped" &&
      emailAttempts < maxAttempts &&
      (!invoice.email_next_retry_at || Date.parse(String(invoice.email_next_retry_at)) <= nowMs);
    return pdfDue || emailDue;
  });
  let processed = 0;
  let pdfRecovered = 0;
  let emailRecovered = 0;
  let failed = 0;
  let skipped = 0;
  for (const invoice of due.slice(0, limit)) {
    processed += 1;
    const hadPdf = invoice.pdf_status === "generated";
    try {
      const updated = await finalizeInvoiceDelivery({ invoiceId: invoice.id, now });
      if (!hadPdf && updated.pdf_status === "generated") pdfRecovered += 1;
      if (updated.pdf_status === "generated" && updated.email_status === "sent") {
        if (hadPdf || updated.email_status === "sent") emailRecovered += 1;
      } else if (updated.pdf_status === "failed" && Number(updated.pdf_attempts ?? 0) >= maxAttempts) {
        failed += 1;
      } else if (updated.email_status === "failed" && Number(updated.email_attempts ?? 0) >= maxAttempts) {
        failed += 1;
      } else {
        skipped += 1;
      }
    } catch (error) {
      failed += 1;
      logEvent("warn", "billing.invoice_retry_failed", { invoiceId: invoice.id, error: errorMessage(error).slice(0, 200) });
    }
  }
  return { processed, pdfRecovered, emailRecovered, failed, skipped };
}

export interface InvoiceReconcileSummary {
  checked: number;
  generated: number;
  failed: number;
  retried: InvoiceRetrySummary;
}

function describePaymentSource(row: Record<string, unknown>, kind: string): { description: string; items: InvoiceLineInput[]; paymentKind: string } {
  if (kind === "credit_package") {
    const credits = Number((row.metadata as Record<string, unknown> | null)?.credits ?? 0);
    const name = String(row.description ?? row.package_id ?? "Credit package");
    const description = credits > 0 && !name.includes(String(credits)) ? `${name} - ${credits} credits` : name;
    return { description, items: [{ description, quantity: 1, unitPrice: Number(row.amount_inr ?? row.amount ?? 0), hsnSacCode: "998314" }], paymentKind: "credit_package" };
  }
  const plan = String(row.plan_key ?? row.plan ?? "plan");
  const option = String(row.billing_option ?? row.billing_cycle ?? "");
  const description = String(row.description ?? `${plan} plan${option ? ` (${option})` : ""}`);
  return {
    description,
    items: [{ description, quantity: 1, unitPrice: Number(row.amount_inr ?? row.amount ?? 0), hsnSacCode: "998314" }],
    paymentKind: "plan",
  };
}

/**
 * Reconciliation worker: finds paid payments recorded in legacy `billing_invoices`,
 * completed checkout intents or paid subscriptions that do not yet have a new
 * GST invoice and issues them idempotently, then retries pending deliveries.
 */
export async function reconcilePaidInvoices(input: { now?: Date; limit?: number } = {}): Promise<InvoiceReconcileSummary> {
  const storeRef = store();
  const existingInvoices = await storeRef.list<InvoiceRecord>("invoices", {}, { limit: 100_000 });
  const existingPaymentIds = new Set(existingInvoices.map((invoice) => String(invoice.razorpay_payment_id)));
  const candidates = new Map<
    string,
    {
      orgId: string;
      userId: string | null;
      paymentId: string;
      orderId: string | null;
      subscriptionId: string | null;
      amountInr: number;
      currency: string;
      kind: string;
      description: string;
      items: InvoiceLineInput[];
      paidAt: string | null;
      source: string;
    }
  >();
  const addCandidate = (paymentId: string, candidate: Omit<NonNullable<ReturnType<typeof candidates.get>>, "paymentId">): void => {
    if (!paymentId || existingPaymentIds.has(paymentId) || candidates.has(paymentId)) return;
    candidates.set(paymentId, { ...candidate, paymentId });
  };

  const legacy = await storeRef.list<Record<string, unknown>>("billing_invoices", {}, { orderBy: "created_at", ascending: true, limit: 5000 });
  for (const row of legacy) {
    const paymentId = String(row.provider_payment_id ?? "");
    const orgId = String(row.org_id ?? "");
    if (!paymentId || !orgId) continue;
    const kind = row.plan_key ? "plan" : "credit_package";
    const described = describePaymentSource(row, kind);
    addCandidate(paymentId, {
      orgId,
      userId: row.user_id ? String(row.user_id) : null,
      orderId: row.provider_order_id ? String(row.provider_order_id) : null,
      subscriptionId: null,
      amountInr: Number(row.amount ?? 0),
      currency: String(row.currency ?? "INR").toUpperCase(),
      kind,
      description: described.description,
      items: described.items,
      paidAt: row.paid_at ? String(row.paid_at) : row.issued_at ? String(row.issued_at) : null,
      source: `billing_invoice:${row.id}`,
    });
  }

  const intents = await storeRef.list<Record<string, unknown>>("billing_checkout_intents", { status: "completed" }, { orderBy: "created_at", ascending: true, limit: 5000 });
  for (const row of intents) {
    const paymentId = String(row.provider_payment_id ?? "");
    const orgId = String(row.org_id ?? "");
    if (!paymentId || !orgId) continue;
    const kind = row.intent_type === "credit_package" ? "credit_package" : "plan";
    const described = describePaymentSource(row, kind);
    addCandidate(paymentId, {
      orgId,
      userId: row.user_id ? String(row.user_id) : null,
      orderId: row.provider_order_id ? String(row.provider_order_id) : null,
      subscriptionId: row.provider_subscription_id ? String(row.provider_subscription_id) : null,
      amountInr: Number(row.amount_inr ?? 0),
      currency: String(row.currency ?? "INR").toUpperCase(),
      kind,
      description: described.description,
      items: described.items,
      paidAt: row.updated_at ? String(row.updated_at) : row.created_at ? String(row.created_at) : null,
      source: `checkout_intent:${row.id}`,
    });
  }

  const subscriptions = await storeRef.list<Record<string, unknown>>("subscriptions", {}, { orderBy: "created_at", ascending: true, limit: 5000 });
  for (const row of subscriptions) {
    const paymentId = String(row.razorpay_payment_id ?? "");
    const orgId = String(row.org_id ?? "");
    if (!paymentId || !orgId) continue;
    const described = describePaymentSource(row, "plan");
    addCandidate(paymentId, {
      orgId,
      userId: null,
      orderId: row.razorpay_order_id ? String(row.razorpay_order_id) : null,
      subscriptionId: row.razorpay_subscription_id ? String(row.razorpay_subscription_id) : null,
      amountInr: Number(row.amount_inr ?? row.amount ?? 0),
      currency: "INR",
      kind: "plan",
      description: described.description,
      items: described.items,
      paidAt: row.current_period_start ? String(row.current_period_start) : null,
      source: `subscription:${row.id}`,
    });
  }

  let checked = 0;
  let generated = 0;
  let failed = 0;
  const limit = input.limit ?? 100;
  for (const candidate of Array.from(candidates.values()).slice(0, limit)) {
    if (!Number.isFinite(candidate.amountInr) || candidate.amountInr <= 0) continue;
    checked += 1;
    const result = await handlePaymentSuccessInvoice({
      orgId: candidate.orgId,
      userId: candidate.userId,
      paymentId: candidate.paymentId,
      orderId: candidate.orderId,
      subscriptionId: candidate.subscriptionId,
      paymentKind: candidate.kind,
      amountInr: candidate.amountInr,
      currency: candidate.currency,
      description: candidate.description,
      items: candidate.items,
      paidAt: candidate.paidAt,
      metadata: { source: candidate.source, reconciled: true },
    });
    if (result) {
      existingPaymentIds.add(candidate.paymentId);
      if (result.created) generated += 1;
    } else {
      failed += 1;
    }
  }
  const retried = await retryPendingInvoiceDeliveries({ ...(input.now ? { now: input.now } : {}) });
  try {
    await getStore().writeAudit({
      org_id: null,
      actor_user_id: null,
      action: "billing.invoice_reconciled",
      resource_type: "invoice",
      resource_id: null,
      metadata: { checked, generated, failed, retriedProcessed: retried.processed },
    });
  } catch {
    // reconciliation audit is best effort
  }
  return { checked, generated, failed, retried };
}
