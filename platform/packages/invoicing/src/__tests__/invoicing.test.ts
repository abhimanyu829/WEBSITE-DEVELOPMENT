import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  allocateInvoiceNumber,
  amountInWords,
  calculateInvoiceTotals,
  financialYearFor,
  formatInvoiceNumber,
  generateInvoiceForPayment,
  integerToIndianWords,
  isValidPdfBytes,
  listInvoiceEvents,
  listInvoiceLineItems,
  refundInvoice,
  renderInvoicePdf,
  updateCompanyBillingSettings,
  voidInvoice,
  type InvoiceStore,
} from "../index";

class MemoryStore implements InvoiceStore {
  tables = new Map<string, Array<Record<string, unknown>>>();
  private matches(row: Record<string, unknown>, filter: Record<string, unknown>): boolean {
    for (const [key, expected] of Object.entries(filter)) {
      if (expected === undefined) continue;
      const actual = row[key];
      if (Array.isArray(expected)) {
        if (!expected.includes(actual as string | number)) return false;
      } else if (expected === null) {
        if (actual !== null && actual !== undefined) return false;
      } else if (actual !== expected) return false;
    }
    return true;
  }
  rows(table: string): Array<Record<string, unknown>> {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }
  async getOne<T = Record<string, unknown>>(table: string, filter: Record<string, unknown>): Promise<T | null> {
    const row = this.rows(table).find((candidate) => this.matches(candidate, filter));
    return row ? (structuredClone(row) as T) : null;
  }
  async list<T = Record<string, unknown>>(table: string, filter: Record<string, unknown> = {}, options: { orderBy?: string; ascending?: boolean; limit?: number } = {}): Promise<T[]> {
    let rows = this.rows(table).filter((candidate) => this.matches(candidate, filter)).map((row) => structuredClone(row));
    if (options.orderBy) {
      const key = options.orderBy;
      const dir = options.ascending === false ? -1 : 1;
      rows = rows.sort((a, b) => (Number(a[key] ?? 0) - Number(b[key] ?? 0) || String(a[key] ?? "").localeCompare(String(b[key] ?? ""))) * dir);
    }
    if (typeof options.limit === "number") rows = rows.slice(0, options.limit);
    return rows as T[];
  }
  async insertRow(table: string, row: Record<string, unknown>): Promise<Record<string, unknown>> {
    const prepared = { id: row.id ?? randomUUID(), created_at: row.created_at ?? new Date().toISOString(), ...row };
    this.rows(table).push(prepared);
    return structuredClone(prepared);
  }
  async updateRows(table: string, filter: Record<string, unknown>, patch: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    const updated: Array<Record<string, unknown>> = [];
    const list = this.rows(table);
    for (let i = 0; i < list.length; i += 1) {
      if (this.matches(list[i]!, filter)) {
        list[i] = { ...list[i]!, ...patch };
        updated.push(structuredClone(list[i]!));
      }
    }
    return updated;
  }
}

const PROFILE = {
  org_id: "org-inv",
  full_name: "Asha Rao",
  billing_email: "asha@example.test",
  company: "Acme Studio",
  gstin: "29ABCDE1234F1Z5",
  street: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  state_code: "29",
  postal_code: "560001",
  country: "IN",
  phone: "+919876543210",
  billing_email_verified: true,
};

function baseLedger(store: MemoryStore): void {
  store.rows("billing_profiles").push({ id: randomUUID(), ...PROFILE });
}

describe("Indian amount in words", () => {
  it("handles lakh/crore grouping, paise and zero", () => {
    expect(integerToIndianWords(0)).toBe("Zero");
    expect(amountInWords(2499)).toBe("Rupees Two Thousand Four Hundred Ninety Nine Only");
    expect(amountInWords(1234567)).toBe("Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Only");
    expect(amountInWords(123456789)).toBe("Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine Only");
    expect(amountInWords(100.5)).toBe("Rupees One Hundred and Paise Fifty Only");
    expect(amountInWords(0)).toBe("Rupees Zero Only");
  });
});

describe("GST tax calculation, numbering and round off", () => {
  it("splits intra-state CGST/SGST from GST-inclusive price", () => {
    const totals = calculateInvoiceTotals({
      items: [{ description: "Pro plan", quantity: 1, unitPrice: 2499, gstRate: 18 }],
      sellerState: "Karnataka",
      sellerStateCode: "29",
      buyerState: "Karnataka",
      buyerStateCode: "29",
      buyerCountry: "IN",
    });
    expect(totals.taxType).toBe("intra_state");
    expect(totals.totalAmount).toBe(2499);
    expect(totals.cgstRate).toBe(9);
    expect(totals.sgstRate).toBe(9);
    expect(totals.igstAmount).toBe(0);
    expect(totals.taxableAmount + totals.taxAmount).toBeCloseTo(2499, 2);
    expect(Math.round((totals.cgstAmount + totals.sgstAmount) * 100) / 100).toBe(totals.taxAmount);
    expect(totals.roundOff).toBe(0);
  });

  it("uses IGST for inter-state and zero GST for export", () => {
    const inter = calculateInvoiceTotals({
      items: [{ description: "Pro plan", unitPrice: 1000, gstRate: 18 }],
      sellerState: "Karnataka",
      sellerStateCode: "29",
      buyerState: "Maharashtra",
      buyerStateCode: "27",
      buyerCountry: "IN",
    });
    expect(inter.taxType).toBe("inter_state");
    expect(inter.igstRate).toBe(18);
    expect(inter.cgstAmount).toBe(0);
    expect(inter.sgstAmount).toBe(0);
    expect(inter.igstAmount).toBe(152.54);

    const exported = calculateInvoiceTotals({
      items: [{ description: "Pro plan", unitPrice: 1000, gstRate: 18 }],
      sellerState: "Karnataka",
      sellerStateCode: "29",
      buyerState: "California",
      buyerStateCode: "CA",
      buyerCountry: "US",
    });
    expect(exported.taxType).toBe("export");
    expect(exported.taxAmount).toBe(0);
    expect(exported.taxableAmount).toBe(1000);
    expect(exported.totalAmount).toBe(1000);
  });

  it("rounds the invoice total to the nearest rupee and records round-off", () => {
    const totals = calculateInvoiceTotals({
      items: [{ description: "Service", unitPrice: 100.5, gstRate: 0 }],
      sellerState: "Karnataka",
      sellerStateCode: "29",
      buyerState: "Karnataka",
      buyerStateCode: "29",
      buyerCountry: "IN",
    });
    expect(totals.totalBeforeRound).toBe(100.5);
    expect(totals.totalAmount).toBe(101);
    expect(totals.roundOff).toBe(0.5);
  });

  it("computes Indian financial year in IST and formats sequential invoice numbers", () => {
    expect(financialYearFor(new Date("2025-03-31T18:29:00.000Z")).financialYear).toBe("2024-25");
    expect(financialYearFor(new Date("2025-03-31T18:30:00.000Z")).financialYear).toBe("2025-26");
    expect(financialYearFor(new Date("2026-04-01T00:00:00.000Z")).financialYear).toBe("2026-27");
    expect(formatInvoiceNumber("ABD", "2025-26", 7)).toBe("ABD/2025-26/0007");
  });

  it("allocates sequential invoice numbers atomically per financial year", async () => {
    const store = new MemoryStore();
    const date = new Date("2025-05-01T06:00:00.000Z");
    const [a, b, c] = await Promise.all([
      allocateInvoiceNumber({ store, prefix: "ABD", date }),
      allocateInvoiceNumber({ store, prefix: "ABD", date }),
      allocateInvoiceNumber({ store, prefix: "ABD", date }),
    ]);
    expect([a.sequence, b.sequence, c.sequence].sort()).toEqual([1, 2, 3]);
    expect(new Set([a.invoiceNumber, b.invoiceNumber, c.invoiceNumber]).size).toBe(3);
    const nextYear = await allocateInvoiceNumber({ store, prefix: "ABD", date: new Date("2026-05-01T06:00:00.000Z") });
    expect(nextYear.sequence).toBe(1);
    expect(nextYear.invoiceNumber).toBe("ABD/2026-27/0001");
  });
});

describe("invoice generation snapshot, idempotency and lifecycle", () => {
  it("generates immutable GST invoice with snapshots, line items, events and PDF idempotently", async () => {
    const store = new MemoryStore();
    baseLedger(store);
    const issuedAt = new Date("2025-05-10T06:00:00.000Z");
    const first = await generateInvoiceForPayment({
      store,
      orgId: "org-inv",
      userId: "user-1",
      paymentId: "pay_123",
      orderId: "order_1",
      paymentKind: "plan_order",
      amountInr: 2499,
      description: "Pro plan (monthly)",
      issuedAt,
      paidAt: issuedAt,
    });
    expect(first.created).toBe(true);
    expect(first.invoice.invoice_number).toBe("ABD/2025-26/0001");
    expect(first.invoice.status).toBe("issued");
    expect(first.invoice.tax_type).toBe("intra_state");
    expect(Number(first.invoice.total_amount)).toBe(2499);
    expect(first.invoice.buyer_name).toBe("Acme Studio");
    expect(first.invoice.buyer_contact_name).toBe("Asha Rao");
    expect(first.invoice.buyer_gstin).toBe("29ABCDE1234F1Z5");
    expect(first.invoice.seller_name).toBe("ABHIBHIDEVELOPER Studio");
    expect(first.invoice.amount_in_words).toContain("Rupees");
    expect(first.invoice.amount_in_words).toContain("Two Thousand Four Hundred Ninety Nine Only");
    expect(first.lineItems).toHaveLength(1);
    expect(Number(first.lineItems[0]!.taxable_amount)).toBeCloseTo(2117.8, 2);
    const events = await listInvoiceEvents(store, first.invoice.id);
    expect(events.map((event) => event.event_type)).toEqual(["issued"]);

    // Idempotent by razorpay_payment_id: no new number, line item or event.
    const duplicate = await generateInvoiceForPayment({
      store,
      orgId: "org-inv",
      paymentId: "pay_123",
      amountInr: 2499,
      description: "Pro plan (monthly)",
      issuedAt,
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.invoice.id).toBe(first.invoice.id);
    expect(duplicate.invoice.invoice_number).toBe("ABD/2025-26/0001");
    expect(await listInvoiceLineItems(store, first.invoice.id)).toHaveLength(1);
    expect(await listInvoiceEvents(store, first.invoice.id)).toHaveLength(1);
    expect(store.rows("invoices")).toHaveLength(1);

    // Second payment gets the next sequential number.
    const second = await generateInvoiceForPayment({
      store,
      orgId: "org-inv",
      paymentId: "pay_124",
      amountInr: 500,
      description: "Credit package - 50 credits",
      issuedAt,
    });
    expect(second.invoice.invoice_number).toBe("ABD/2025-26/0002");

    // PDF is valid and embeds invoice details.
    const pdf = renderInvoicePdf({
      invoice: first.invoice,
      items: first.lineItems,
      sellerLegalName: "ABHIBHIDEVELOPER Studio",
    });
    expect(isValidPdfBytes(pdf)).toBe(true);
    const pdfText = Buffer.from(pdf).toString("latin1");
    expect(pdfText).toContain("ABD/2025-26/0001");
    expect(pdfText).toContain("TAX INVOICE");
  });

  it("void and refund lifecycle preserves immutable amounts and appends events", async () => {
    const store = new MemoryStore();
    baseLedger(store);
    const now = new Date("2025-05-11T06:00:00.000Z");
    const a = await generateInvoiceForPayment({ store, orgId: "org-inv", paymentId: "pay_a", amountInr: 1180, issuedAt: now, paidAt: now });
    const b = await generateInvoiceForPayment({ store, orgId: "org-inv", paymentId: "pay_b", amountInr: 2360, issuedAt: now, paidAt: now });
    const voided = await voidInvoice({ store, invoiceId: a.invoice.id, actorUserId: "admin-1", reason: "Duplicate payment", now });
    expect(voided.status).toBe("void");
    expect(Number(voided.total_amount)).toBe(1180);
    expect((await listInvoiceEvents(store, a.invoice.id)).map((event) => event.event_type)).toEqual(["issued", "voided"]);
    await expect(voidInvoice({ store, invoiceId: a.invoice.id, actorUserId: "admin-1", reason: "again" })).rejects.toMatchObject({ code: "CONFLICT" });

    const refunded = await refundInvoice({ store, invoiceId: b.invoice.id, actorUserId: "admin-2", reason: "Customer request", amount: 1000, now });
    expect(refunded.status).toBe("refunded");
    expect(Number(refunded.refund_amount)).toBe(1000);
    expect(Number(refunded.total_amount)).toBe(2360);
    expect((await listInvoiceEvents(store, b.invoice.id)).map((event) => event.event_type)).toEqual(["issued", "refunded"]);
    await expect(refundInvoice({ store, invoiceId: b.invoice.id, actorUserId: "admin-2", reason: "too much", amount: 5000 })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("uses updated company settings for future invoices only and handles export buyers", async () => {
    const store = new MemoryStore();
    baseLedger(store);
    await updateCompanyBillingSettings({
      store,
      actorUserId: "admin-1",
      patch: { legal_name: "Acme Seller Pvt Ltd", company_name: "Acme Seller", gstin: "29AAACS1234A1Z5", state: "Karnataka", state_code: "29", invoice_prefix: "ACME" },
    });
    const now = new Date("2025-06-01T06:00:00.000Z");
    const first = await generateInvoiceForPayment({ store, orgId: "org-inv", paymentId: "pay_export_1", amountInr: 1180, issuedAt: now });
    expect(first.invoice.invoice_number).toBe("ACME/2025-26/0001");
    expect(first.invoice.seller_name).toBe("Acme Seller Pvt Ltd");

    await store.insertRow("billing_profiles", {
      id: randomUUID(),
      org_id: "org-us",
      full_name: "Sam Export",
      billing_email: "sam@example.test",
      street: "1 Market St",
      city: "San Francisco",
      state: "California",
      state_code: "CA",
      postal_code: "94105",
      country: "US",
      phone: "+14155550100",
      billing_email_verified: true,
    });
    const exported = await generateInvoiceForPayment({ store, orgId: "org-us", paymentId: "pay_export_2", amountInr: 1180, issuedAt: now });
    expect(exported.invoice.tax_type).toBe("export");
    expect(Number(exported.invoice.tax_amount)).toBe(0);
    expect(Number(exported.invoice.total_amount)).toBe(1180);
  });

  it("persists line items and events only through the append-only invoice_events table", async () => {
    const store = new MemoryStore();
    baseLedger(store);
    const now = new Date("2025-07-01T06:00:00.000Z");
    const generated = await generateInvoiceForPayment({ store, orgId: "org-inv", paymentId: "pay_events", amountInr: 100, issuedAt: now });
    const eventCount = store.rows("invoice_events").length;
    await voidInvoice({ store, invoiceId: generated.invoice.id, actorUserId: "admin-1", reason: "test void", now });
    expect(store.rows("invoice_events").length).toBe(eventCount + 1);
    // No invoice event rows were mutated: issued event metadata remains intact.
    const issued = store.rows("invoice_events").find((row) => row.event_type === "issued");
    expect(issued?.metadata).toMatchObject({ paymentId: "pay_events" });
    expect((issued?.metadata as Record<string, unknown> | undefined)?.invoiceNumber).toBe(generated.invoice.invoice_number);
  });
});
