import { AppError } from "@getlayers/shared";
import { amountInWords } from "./amount-words";
import { allocateInvoiceNumber } from "./numbering";
import { calculateInvoiceTotals } from "./tax";
import {
  DEFAULT_COMPANY_BILLING_SETTINGS,
  type CompanyBillingSettings,
  type InvoiceEventRecord,
  type InvoiceLineInput,
  type InvoiceLineItemRecord,
  type InvoiceRecord,
  type InvoiceStore,
} from "./types";

function toIso(value: string | Date | null | undefined, fallback: Date): string {
  if (!value) return fallback.toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback.toISOString() : date.toISOString();
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function nullableStr(value: unknown): string | null {
  const value2 = str(value);
  return value2.length > 0 ? value2 : null;
}

export function normalizeCompanyBillingSettings(row: Record<string, unknown> | null | undefined): CompanyBillingSettings {
  if (!row) return { ...DEFAULT_COMPANY_BILLING_SETTINGS };
  const merged: CompanyBillingSettings = {
    ...DEFAULT_COMPANY_BILLING_SETTINGS,
    ...(typeof row.id === "string" ? { id: row.id } : {}),
    singleton_key: "default",
    legal_name: str(row.legal_name) || DEFAULT_COMPANY_BILLING_SETTINGS.legal_name,
    company_name: str(row.company_name) || str(row.legal_name) || DEFAULT_COMPANY_BILLING_SETTINGS.company_name,
    address_line1: nullableStr(row.address_line1),
    address_line2: nullableStr(row.address_line2),
    city: nullableStr(row.city),
    state: nullableStr(row.state),
    state_code: nullableStr(row.state_code),
    postal_code: nullableStr(row.postal_code),
    country: (str(row.country) || "IN").toUpperCase(),
    gstin: nullableStr(row.gstin)?.toUpperCase() ?? null,
    pan: nullableStr(row.pan)?.toUpperCase() ?? null,
    support_email: nullableStr(row.support_email),
    billing_email: nullableStr(row.billing_email),
    phone: nullableStr(row.phone),
    invoice_prefix: (str(row.invoice_prefix) || "ABD").toUpperCase().replace(/[^A-Z0-9]/g, "") || "ABD",
    default_currency: (str(row.default_currency) || "INR").toUpperCase(),
    default_gst_rate: Number.isFinite(Number(row.default_gst_rate)) ? Number(row.default_gst_rate) : DEFAULT_COMPANY_BILLING_SETTINGS.default_gst_rate,
    invoice_terms: nullableStr(row.invoice_terms),
    bank_name: nullableStr(row.bank_name),
    bank_account: nullableStr(row.bank_account),
    ifsc: nullableStr(row.ifsc),
    invoice_footer: nullableStr(row.invoice_footer),
  };
  return merged;
}

export async function getCompanyBillingSettings(store: InvoiceStore): Promise<CompanyBillingSettings> {
  let row = await store.getOne<Record<string, unknown>>("company_billing_settings", { singleton_key: "default" });
  if (!row) {
    const rows = await store.list<Record<string, unknown>>("company_billing_settings", {}, { orderBy: "created_at", ascending: true, limit: 1 });
    row = rows[0] ?? null;
  }
  return normalizeCompanyBillingSettings(row);
}

export async function updateCompanyBillingSettings(input: {
  store: InvoiceStore;
  patch: Partial<CompanyBillingSettings>;
  actorUserId?: string | null;
  now?: Date;
}): Promise<CompanyBillingSettings> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const existingRow = await input.store.getOne<Record<string, unknown>>("company_billing_settings", { singleton_key: "default" });
  const existing = normalizeCompanyBillingSettings(existingRow);
  const merged: CompanyBillingSettings = { ...existing, ...input.patch, singleton_key: "default" };
  // Validate invoice prefix and GST rate defensively.
  const prefix = merged.invoice_prefix.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z0-9]{2,8}$/.test(prefix)) throw new AppError("VALIDATION_ERROR", "Invoice prefix must be 2-8 uppercase letters or digits.", 400);
  const rate = Number(merged.default_gst_rate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new AppError("VALIDATION_ERROR", "Default GST rate must be between 0 and 100.", 400);
  merged.invoice_prefix = prefix;
  merged.default_gst_rate = rate;
  const payload: Record<string, unknown> = {
    singleton_key: "default",
    legal_name: merged.legal_name,
    company_name: merged.company_name,
    address_line1: merged.address_line1,
    address_line2: merged.address_line2,
    city: merged.city,
    state: merged.state,
    state_code: merged.state_code,
    postal_code: merged.postal_code,
    country: merged.country,
    gstin: merged.gstin,
    pan: merged.pan,
    support_email: merged.support_email,
    billing_email: merged.billing_email,
    phone: merged.phone,
    invoice_prefix: merged.invoice_prefix,
    default_currency: merged.default_currency,
    default_gst_rate: merged.default_gst_rate,
    invoice_terms: merged.invoice_terms,
    bank_name: merged.bank_name,
    bank_account: merged.bank_account,
    ifsc: merged.ifsc,
    invoice_footer: merged.invoice_footer,
    updated_by: input.actorUserId ?? null,
    updated_at: nowIso,
  };
  if (existingRow) {
    await input.store.updateRows("company_billing_settings", { id: existingRow.id }, payload);
  } else {
    await input.store.insertRow("company_billing_settings", { ...payload, created_at: nowIso });
  }
  return getCompanyBillingSettings(input.store);
}

export async function appendInvoiceEvent(input: {
  store: InvoiceStore;
  invoiceId: string;
  orgId: string;
  eventType: string;
  actorType?: "system" | "user" | "admin";
  actorUserId?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  now?: Date;
}): Promise<InvoiceEventRecord> {
  const row = await input.store.insertRow("invoice_events", {
    invoice_id: input.invoiceId,
    org_id: input.orgId,
    event_type: input.eventType,
    actor_type: input.actorType ?? "system",
    actor_user_id: input.actorUserId ?? null,
    reason: input.reason ?? null,
    metadata: input.metadata ?? {},
    created_at: (input.now ?? new Date()).toISOString(),
  });
  return row as unknown as InvoiceEventRecord;
}

export async function listInvoiceEvents(store: InvoiceStore, invoiceId: string): Promise<InvoiceEventRecord[]> {
  return store.list<InvoiceEventRecord>("invoice_events", { invoice_id: invoiceId }, { orderBy: "created_at", ascending: true });
}

export async function listInvoiceLineItems(store: InvoiceStore, invoiceId: string): Promise<InvoiceLineItemRecord[]> {
  return store.list<InvoiceLineItemRecord>("invoice_line_items", { invoice_id: invoiceId }, { orderBy: "position", ascending: true });
}

export interface GenerateInvoiceForPaymentInput {
  store: InvoiceStore;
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
  issuedAt?: string | Date | null;
  metadata?: Record<string, unknown>;
  taxInclusive?: boolean;
}

export interface GenerateInvoiceResult {
  created: boolean;
  invoice: InvoiceRecord;
  lineItems: InvoiceLineItemRecord[];
}

function profileSnapshot(row: Record<string, unknown>): {
  fullName: string;
  billingEmail: string;
  company: string | null;
  taxId: string | null;
  street: string;
  city: string;
  state: string;
  stateCode: string | null;
  postalCode: string;
  country: string;
  phone: string | null;
} {
  const taxId = nullableStr(row.tax_id) ?? nullableStr(row.gstin);
  return {
    fullName: str(row.full_name),
    billingEmail: str(row.billing_email).toLowerCase(),
    company: nullableStr(row.company_name) ?? nullableStr(row.company),
    taxId: taxId ? taxId.toUpperCase() : null,
    street: str(row.street) || str(row.address_line1),
    city: str(row.city),
    state: str(row.state),
    stateCode: nullableStr(row.state_code),
    postalCode: str(row.postal_code),
    country: (str(row.country) || "IN").toUpperCase(),
    phone: nullableStr(row.phone),
  };
}

/**
 * Issues an immutable GST invoice for a captured payment.
 *
 * Idempotent by `razorpay_payment_id`: if an invoice already exists for the
 * payment it is returned unchanged without allocating a new number or
 * duplicating line items/events.
 */
export async function generateInvoiceForPayment(input: GenerateInvoiceForPaymentInput): Promise<GenerateInvoiceResult> {
  const store = input.store;
  const paymentId = String(input.paymentId ?? "").trim();
  if (!paymentId) throw new AppError("VALIDATION_ERROR", "A Razorpay payment id is required to generate an invoice.", 400);
  const existing = await store.getOne<InvoiceRecord>("invoices", { razorpay_payment_id: paymentId });
  if (existing) {
    return { created: false, invoice: existing, lineItems: await listInvoiceLineItems(store, existing.id) };
  }

  const amountInr = Number(input.amountInr);
  if (!Number.isFinite(amountInr) || amountInr <= 0) {
    throw new AppError("VALIDATION_ERROR", "Invoice amount must be a positive number.", 400);
  }

  const profileRow = await store.getOne<Record<string, unknown>>("billing_profiles", { org_id: input.orgId });
  if (!profileRow) {
    throw new AppError("BILLING_PROFILE_MISSING", "A billing profile is required before an invoice can be issued.", 409, {
      redirectTo: "/dashboard/billing-profile",
    });
  }
  const profile = profileSnapshot(profileRow);
  if (!profile.fullName || !profile.billingEmail || !profile.street || !profile.city || !profile.state || !profile.postalCode) {
    throw new AppError("BILLING_PROFILE_INCOMPLETE", "The billing profile is incomplete; update it before an invoice can be issued.", 409, {
      redirectTo: "/dashboard/billing-profile",
    });
  }

  const settings = await getCompanyBillingSettings(store);
  const currency = (input.currency || settings.default_currency || "INR").toUpperCase();
  const now = new Date();
  const issuedIso = toIso(input.issuedAt, now);
  const paidIso = toIso(input.paidAt, new Date(issuedIso));
  const items: InvoiceLineInput[] =
    input.items && input.items.length > 0
      ? input.items
      : [
          {
            description: input.description?.trim() || "Subscription payment",
            quantity: 1,
            unitPrice: amountInr,
            gstRate: settings.default_gst_rate,
            hsnSacCode: "998314",
          },
        ];

  const totals = calculateInvoiceTotals({
    items,
    sellerState: settings.state,
    sellerStateCode: settings.state_code,
    sellerGstin: settings.gstin,
    buyerState: profile.state,
    buyerStateCode: profile.stateCode,
    buyerCountry: profile.country,
    buyerGstin: profile.taxId,
    defaultGstRate: settings.default_gst_rate,
    taxInclusive: input.taxInclusive !== false,
  });

  const allocation = await allocateInvoiceNumber({
    store,
    prefix: settings.invoice_prefix,
    date: new Date(issuedIso),
  });

  const buyerName = profile.company || profile.fullName;
  const sellerAddress = [settings.address_line1, settings.address_line2].filter(Boolean).join(", ") || null;
  const invoiceRow: Record<string, unknown> = {
    org_id: input.orgId,
    user_id: input.userId ?? null,
    invoice_number: allocation.invoiceNumber,
    financial_year: allocation.financialYear,
    sequence_number: allocation.sequence,
    status: "issued",
    payment_status: "paid",
    payment_kind: input.paymentKind ?? "plan",
    razorpay_payment_id: paymentId,
    razorpay_order_id: input.orderId ?? null,
    razorpay_subscription_id: input.subscriptionId ?? null,
    currency,
    seller_name: settings.legal_name || settings.company_name,
    seller_address: sellerAddress,
    seller_city: settings.city,
    seller_state: settings.state,
    seller_state_code: settings.state_code,
    seller_postal_code: settings.postal_code,
    seller_country: settings.country,
    seller_gstin: settings.gstin,
    seller_pan: settings.pan,
    seller_email: settings.billing_email || settings.support_email,
    seller_phone: settings.phone,
    buyer_name: buyerName,
    buyer_contact_name: profile.fullName,
    buyer_email: profile.billingEmail,
    buyer_phone: profile.phone,
    buyer_address: profile.street,
    buyer_city: profile.city,
    buyer_state: profile.state,
    buyer_state_code: profile.stateCode,
    buyer_postal_code: profile.postalCode,
    buyer_country: profile.country,
    buyer_gstin: profile.taxId,
    place_of_supply: totals.placeOfSupply,
    tax_type: totals.taxType,
    subtotal: totals.subtotal,
    discount_amount: totals.discountAmount,
    taxable_amount: totals.taxableAmount,
    cgst_rate: totals.cgstRate,
    cgst_amount: totals.cgstAmount,
    sgst_rate: totals.sgstRate,
    sgst_amount: totals.sgstAmount,
    igst_rate: totals.igstRate,
    igst_amount: totals.igstAmount,
    tax_amount: totals.taxAmount,
    round_off: totals.roundOff,
    total_amount: totals.totalAmount,
    amount_in_words: amountInWords(totals.totalAmount, currency === "INR" ? "Rupees" : currency),
    description: input.description ?? items[0]?.description ?? null,
    issued_at: issuedIso,
    paid_at: paidIso,
    pdf_status: "pending",
    pdf_attempts: 0,
    email_status: "pending",
    email_attempts: 0,
    metadata: {
      ...(input.metadata ?? {}),
      taxInclusive: input.taxInclusive !== false,
      paymentAmountInr: amountInr,
    },
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  };

  let inserted: InvoiceRecord;
  try {
    inserted = (await store.insertRow("invoices", invoiceRow)) as unknown as InvoiceRecord;
  } catch (error) {
    // Another worker may have issued the invoice concurrently; resolve idempotently.
    const raced = await store.getOne<InvoiceRecord>("invoices", { razorpay_payment_id: paymentId });
    if (raced) return { created: false, invoice: raced, lineItems: await listInvoiceLineItems(store, raced.id) };
    throw error;
  }

  const insertedItems: InvoiceLineItemRecord[] = [];
  for (const line of totals.lines) {
    const row = await store.insertRow("invoice_line_items", {
      invoice_id: inserted.id,
      org_id: input.orgId,
      position: line.position,
      description: line.description,
      hsn_sac_code: line.hsn_sac_code,
      quantity: line.quantity,
      unit_price: line.unit_price,
      discount_amount: line.discount_amount,
      taxable_amount: line.taxable_amount,
      gst_rate: line.gst_rate,
      cgst_amount: line.cgst_amount,
      sgst_amount: line.sgst_amount,
      igst_amount: line.igst_amount,
      line_total: line.line_total,
      metadata: {},
      created_at: now.toISOString(),
    });
    insertedItems.push(row as unknown as InvoiceLineItemRecord);
  }

  await appendInvoiceEvent({
    store,
    invoiceId: inserted.id,
    orgId: input.orgId,
    eventType: "issued",
    actorType: "system",
    metadata: {
      invoiceNumber: inserted.invoice_number,
      financialYear: inserted.financial_year,
      paymentKind: input.paymentKind ?? "plan",
      taxType: totals.taxType,
      totalAmount: totals.totalAmount,
      paymentId,
    },
    now: new Date(issuedIso),
  });

  return { created: true, invoice: inserted, lineItems: insertedItems };
}

export function computeRetryDelayMs(attempts: number): number {
  const safeAttempts = Math.max(1, Math.trunc(attempts));
  return Math.min(60_000 * Math.pow(2, safeAttempts - 1), 24 * 60 * 60 * 1000);
}

export function computeNextRetryAt(attempts: number, now: Date = new Date()): string {
  return new Date(now.getTime() + computeRetryDelayMs(attempts)).toISOString();
}
