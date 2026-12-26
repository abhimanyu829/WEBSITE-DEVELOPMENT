import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requirePlatformAdminPage } from "@/lib/auth";
import { hasSecurityPermission } from "@/lib/security-permissions";
import { formatDate, formatRelativeTime } from "@getlayers/ui";
import { getInvoiceForAdmin } from "@/features/billing/invoices";
import { AdminInvoiceDetailActions } from "@/components/admin/AdminInvoiceDetailActions";
import { InvoiceDownloadButton } from "@/components/dashboard/InvoiceDownloadButton";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin — Invoice detail" };

function money(value: unknown, currency = "INR"): string {
  return `${currency} ${Number(value ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default async function AdminInvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePlatformAdminPage();
  if (!hasSecurityPermission(auth, "invoices.manage")) notFound();
  const { id } = await params;
  const detail = await getInvoiceForAdmin(id);
  if (!detail) notFound();
  const { invoice, lineItems, events } = detail;
  const currency = invoice.currency || "INR";
  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <Link href="/admin/invoices" className="btn btn-ghost btn-sm">
          <ArrowLeft size={14} /> All invoices
        </Link>
      </div>
      <div className="admin-head">
        <div>
          <h1 className="mono">{invoice.invoice_number}</h1>
          <p>
            Issued {formatDate(invoice.issued_at)} · {invoice.status} · Workspace <span className="mono">{invoice.org_id}</span> · Payment <span className="mono">{invoice.razorpay_payment_id}</span>
          </p>
        </div>
        <InvoiceDownloadButton invoiceId={invoice.id} endpoint={`/api/admin/invoices/${invoice.id}/pdf`} label="Signed PDF link" />
      </div>

      {invoice.status === "void" && (
        <div className="alert error" style={{ marginBottom: 18 }}>
          <strong>Voided</strong> {formatDate(invoice.voided_at)} — {invoice.void_reason ?? "No reason recorded."}
        </div>
      )}
      {invoice.status === "refunded" && (
        <div className="alert info" style={{ marginBottom: 18 }}>
          <strong>Refunded</strong> {formatDate(invoice.refunded_at)} — {invoice.refund_reason ?? "No reason recorded."} ({money(invoice.refund_amount ?? invoice.total_amount, currency)})
        </div>
      )}

      <div className="dash-panels" style={{ gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr)", marginTop: 0, marginBottom: 22 }}>
        <section className="glass-card">
          <h3>Buyer snapshot</h3>
          <dl className="kv">
            <dt>Name</dt>
            <dd>{invoice.buyer_name}</dd>
            <dt>Contact</dt>
            <dd>{invoice.buyer_contact_name ?? "-"}</dd>
            <dt>Email</dt>
            <dd>{invoice.buyer_email ?? "-"}</dd>
            <dt>Phone</dt>
            <dd>{invoice.buyer_phone ?? "-"}</dd>
            <dt>Address</dt>
            <dd>{[invoice.buyer_address, invoice.buyer_city, invoice.buyer_state, invoice.buyer_postal_code, invoice.buyer_country].filter(Boolean).join(", ")}</dd>
            <dt>GSTIN / Tax ID</dt>
            <dd>{invoice.buyer_gstin ?? "-"}</dd>
            <dt>Place of supply</dt>
            <dd>{invoice.place_of_supply ?? "-"}</dd>
          </dl>
        </section>
        <section className="glass-card">
          <h3>Amounts</h3>
          <dl className="kv">
            <dt>Taxable value</dt>
            <dd>{money(invoice.taxable_amount, currency)}</dd>
            <dt>CGST</dt>
            <dd>{money(invoice.cgst_amount, currency)} ({Number(invoice.cgst_rate ?? 0)}%)</dd>
            <dt>SGST</dt>
            <dd>{money(invoice.sgst_amount, currency)} ({Number(invoice.sgst_rate ?? 0)}%)</dd>
            <dt>IGST</dt>
            <dd>{money(invoice.igst_amount, currency)} ({Number(invoice.igst_rate ?? 0)}%)</dd>
            <dt>Total tax</dt>
            <dd>{money(invoice.tax_amount, currency)}</dd>
            <dt>Round off</dt>
            <dd>{money(invoice.round_off, currency)}</dd>
            <dt>Grand total</dt>
            <dd><strong>{money(invoice.total_amount, currency)}</strong></dd>
            <dt>In words</dt>
            <dd>{invoice.amount_in_words}</dd>
            <dt>PDF storage path</dt>
            <dd className="mono" style={{ fontSize: 11 }}>{invoice.pdf_storage_path ?? "not generated"}</dd>
            <dt>PDF status</dt>
            <dd>{invoice.pdf_status ?? "pending"} (attempts: {invoice.pdf_attempts ?? 0})</dd>
            <dt>Email status</dt>
            <dd>{invoice.email_status ?? "pending"} (attempts: {invoice.email_attempts ?? 0})</dd>
          </dl>
        </section>
      </div>

      <section className="glass-card" style={{ marginBottom: 22 }}>
        <h3>Line items</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead>
              <tr><th>Description</th><th>HSN/SAC</th><th>Qty</th><th>Unit price</th><th>Taxable</th><th>GST</th><th>Total</th></tr>
            </thead>
            <tbody>
              {lineItems.map((item, index) => (
                <tr key={item.id ?? index}>
                  <td className="cell-main">{item.description}</td>
                  <td>{item.hsn_sac_code ?? "-"}</td>
                  <td>{Number(item.quantity)}</td>
                  <td>{money(item.unit_price, currency)}</td>
                  <td>{money(item.taxable_amount, currency)}</td>
                  <td>{Number(item.gst_rate ?? 0)}%</td>
                  <td>{money(item.line_total, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", marginTop: 0 }}>
        <AdminInvoiceDetailActions invoiceId={invoice.id} status={invoice.status} />
        <section className="glass-card">
          <h3>Append-only events</h3>
          <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
            {events.map((event, index) => (
              <div key={event.id ?? index} style={{ fontSize: 13 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  <span><span className="badge">{event.event_type}</span> <span className="faint">{event.actor_type}</span></span>
                  <span className="faint">{formatRelativeTime(event.created_at)}</span>
                </div>
                {event.reason && <div className="faint" style={{ fontSize: 12, marginTop: 3 }}>Reason: {event.reason}</div>}
              </div>
            ))}
            {events.length === 0 && <p className="faint">No events recorded.</p>}
          </div>
        </section>
      </div>
    </>
  );
}
