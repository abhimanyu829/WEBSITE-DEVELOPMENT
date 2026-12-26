import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { formatDate, formatRelativeTime } from "@getlayers/ui";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { getOrgInvoiceDetail } from "@/features/billing/invoices";
import { InvoiceDownloadButton } from "@/components/dashboard/InvoiceDownloadButton";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Invoice detail" };

function money(value: unknown, currency = "INR"): string {
  return `${currency} ${Number(value ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const { id } = await params;
  const detail = await getOrgInvoiceDetail(auth.orgId, id);
  if (!detail) notFound();
  const { invoice, lineItems, events } = detail;
  const currency = invoice.currency || "INR";
  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <Link href="/dashboard/invoices" className="btn btn-ghost btn-sm">
          <ArrowLeft size={14} /> All invoices
        </Link>
      </div>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Invoice</span>
          <h1 className="mono" style={{ fontSize: 30 }}>{invoice.invoice_number}</h1>
          <p className="muted" style={{ margin: "10px 0 0" }}>
            Issued {formatDate(invoice.issued_at)} · {invoice.status} · {invoice.tax_type === "intra_state" ? "CGST + SGST" : invoice.tax_type === "inter_state" ? "IGST" : "Export (zero-rated)"}
          </p>
        </div>
        <InvoiceDownloadButton invoiceId={invoice.id} />
      </div>

      <div className="dash-panels" style={{ gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr)", marginTop: 0, marginBottom: 24 }}>
        <section className="glass-card">
          <h3>Billed to</h3>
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
            <dt>Payment reference</dt>
            <dd className="mono" style={{ fontSize: 11.5 }}>{invoice.razorpay_payment_id}</dd>
          </dl>
        </section>
        <section className="glass-card">
          <h3>Issued by</h3>
          <dl className="kv">
            <dt>Seller</dt>
            <dd>{invoice.seller_name}</dd>
            <dt>Address</dt>
            <dd>{[invoice.seller_address, invoice.seller_city, invoice.seller_state, invoice.seller_postal_code, invoice.seller_country].filter(Boolean).join(", ")}</dd>
            <dt>GSTIN</dt>
            <dd>{invoice.seller_gstin ?? "-"}</dd>
            <dt>PAN</dt>
            <dd>{invoice.seller_pan ?? "-"}</dd>
          </dl>
          <h3 style={{ marginTop: 20 }}>Totals</h3>
          <dl className="kv">
            <dt>Taxable value</dt>
            <dd>{money(invoice.taxable_amount, currency)}</dd>
            {invoice.tax_type === "intra_state" ? (
              <>
                <dt>CGST @ {Number(invoice.cgst_rate ?? 0)}%</dt>
                <dd>{money(invoice.cgst_amount, currency)}</dd>
                <dt>SGST @ {Number(invoice.sgst_rate ?? 0)}%</dt>
                <dd>{money(invoice.sgst_amount, currency)}</dd>
              </>
            ) : invoice.tax_type === "inter_state" ? (
              <>
                <dt>IGST @ {Number(invoice.igst_rate ?? 0)}%</dt>
                <dd>{money(invoice.igst_amount, currency)}</dd>
              </>
            ) : (
              <>
                <dt>GST</dt>
                <dd>Export — zero rated</dd>
              </>
            )}
            <dt>Total tax</dt>
            <dd>{money(invoice.tax_amount, currency)}</dd>
            <dt>Round off</dt>
            <dd>{money(invoice.round_off, currency)}</dd>
            <dt>Grand total</dt>
            <dd><strong>{money(invoice.total_amount, currency)}</strong></dd>
            <dt>In words</dt>
            <dd>{invoice.amount_in_words}</dd>
          </dl>
        </section>
      </div>

      <section className="glass-card" style={{ marginBottom: 24 }}>
        <h3>Line items</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead>
              <tr>
                <th>Description</th>
                <th>HSN/SAC</th>
                <th>Qty</th>
                <th>Unit price</th>
                <th>Taxable</th>
                <th>GST</th>
                <th>Total</th>
              </tr>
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

      <section className="glass-card">
        <h3>Invoice timeline</h3>
        <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
          {events.map((event, index) => (
            <div key={event.id ?? index} style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", fontSize: 13 }}>
              <span><span className="badge">{event.event_type}</span> <span className="faint">{event.actor_type}</span></span>
              <span className="faint">{formatRelativeTime(event.created_at)}</span>
            </div>
          ))}
          {events.length === 0 && <p className="faint">No events recorded.</p>}
        </div>
        <p className="faint" style={{ fontSize: 12, marginTop: 14 }}>
          Invoice snapshots are immutable after issuance. Lifecycle events are append-only.
        </p>
      </section>
    </>
  );
}
