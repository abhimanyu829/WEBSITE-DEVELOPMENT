import { AppError } from "@getlayers/shared";
import { appendInvoiceEvent } from "./generate";
import type { InvoiceRecord, InvoiceStore } from "./types";

async function loadInvoice(store: InvoiceStore, invoiceId: string, orgId?: string | null): Promise<InvoiceRecord> {
  const invoice = await store.getOne<InvoiceRecord>("invoices", { id: invoiceId });
  if (!invoice) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  if (orgId && String(invoice.org_id) !== String(orgId)) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  return invoice;
}

/** Marks an issued invoice void (immutable snapshot is preserved; only status/lifecycle fields change). */
export async function voidInvoice(input: {
  store: InvoiceStore;
  invoiceId: string;
  orgId?: string | null;
  actorUserId: string;
  reason: string;
  now?: Date;
}): Promise<InvoiceRecord> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const invoice = await loadInvoice(input.store, input.invoiceId, input.orgId);
  if (invoice.status === "void" || invoice.status === "refunded") {
    throw new AppError("CONFLICT", `Invoice is already ${invoice.status}.`, 409, { code: "INVOICE_NOT_VOIDABLE", status: invoice.status });
  }
  const updated = await input.store.updateRows(
    "invoices",
    { id: invoice.id, status: invoice.status },
    { status: "void", voided_at: nowIso, voided_by: input.actorUserId, void_reason: input.reason, updated_at: nowIso },
  );
  if (updated.length === 0) throw new AppError("CONFLICT", "Invoice status changed while voiding. Refresh and retry.", 409);
  await appendInvoiceEvent({
    store: input.store,
    invoiceId: invoice.id,
    orgId: String(invoice.org_id),
    eventType: "voided",
    actorType: "admin",
    actorUserId: input.actorUserId,
    reason: input.reason,
    metadata: { previousStatus: invoice.status, totalAmount: Number(invoice.total_amount ?? 0) },
    now,
  });
  return (updated[0] as unknown as InvoiceRecord) ?? { ...invoice, status: "void" };
}

/** Marks an invoice refunded and records the refunded amount (full by default). */
export async function refundInvoice(input: {
  store: InvoiceStore;
  invoiceId: string;
  orgId?: string | null;
  actorUserId: string;
  reason: string;
  amount?: number;
  now?: Date;
}): Promise<InvoiceRecord> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const invoice = await loadInvoice(input.store, input.invoiceId, input.orgId);
  if (invoice.status === "void" || invoice.status === "refunded") {
    throw new AppError("CONFLICT", `Invoice is already ${invoice.status}.`, 409, { code: "INVOICE_NOT_REFUNDABLE", status: invoice.status });
  }
  const total = Number(invoice.total_amount ?? 0);
  const refundAmount = input.amount !== undefined ? Number(input.amount) : total;
  if (!Number.isFinite(refundAmount) || refundAmount <= 0 || refundAmount > total + 0.009) {
    throw new AppError("VALIDATION_ERROR", "Refund amount must be positive and cannot exceed the invoice total.", 400);
  }
  const updated = await input.store.updateRows(
    "invoices",
    { id: invoice.id, status: invoice.status },
    {
      status: "refunded",
      refunded_at: nowIso,
      refunded_by: input.actorUserId,
      refund_reason: input.reason,
      refund_amount: Math.round(refundAmount * 100) / 100,
      updated_at: nowIso,
    },
  );
  if (updated.length === 0) throw new AppError("CONFLICT", "Invoice status changed while refunding. Refresh and retry.", 409);
  await appendInvoiceEvent({
    store: input.store,
    invoiceId: invoice.id,
    orgId: String(invoice.org_id),
    eventType: "refunded",
    actorType: "admin",
    actorUserId: input.actorUserId,
    reason: input.reason,
    metadata: { previousStatus: invoice.status, refundAmount: Math.round(refundAmount * 100) / 100, totalAmount: total },
    now,
  });
  return (updated[0] as unknown as InvoiceRecord) ?? { ...invoice, status: "refunded" };
}
