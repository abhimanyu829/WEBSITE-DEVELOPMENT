import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowUpRight, ReceiptIndianRupee } from "lucide-react";
import { formatDate } from "@getlayers/ui";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { listOrgInvoices } from "@/features/billing/invoices";
import { InvoiceDownloadButton } from "@/components/dashboard/InvoiceDownloadButton";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Invoices" };

export default async function InvoicesPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const invoices = await listOrgInvoices(auth.orgId);
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Invoices</span>
          <h1>GST invoices.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>
            Every successful payment issues an immutable GST tax invoice with sequential numbering. PDF downloads use short-lived signed links (15 minutes) and are never public.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <Link href="/dashboard/billing-profile" className="btn btn-ghost">
            Billing profile <ArrowUpRight size={15} />
          </Link>
        </div>
      </div>

      <section className="glass-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>Invoice history</h3>
          <span className="badge info">{invoices.length} invoice{invoices.length === 1 ? "" : "s"}</span>
        </div>
        {invoices.length === 0 ? (
          <div className="empty-state">
            <ReceiptIndianRupee size={22} />
            <h3>No invoices yet</h3>
            <p>Your first invoice is issued automatically after a successful payment.</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table" style={{ minWidth: 820 }}>
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Issued</th>
                  <th>Status</th>
                  <th>Tax type</th>
                  <th>Total</th>
                  <th>PDF</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td className="cell-main">
                      <Link href={`/dashboard/invoices/${invoice.id}`} className="mono" style={{ fontSize: 12 }}>
                        {invoice.invoice_number}
                      </Link>
                      <div className="cell-sub">{invoice.description ?? invoice.financial_year}</div>
                    </td>
                    <td>{formatDate(invoice.issued_at)}</td>
                    <td>
                      <span className={`badge ${invoice.status === "issued" ? "success" : invoice.status === "void" ? "danger" : "warn"}`}>{invoice.status}</span>
                    </td>
                    <td>{invoice.tax_type === "intra_state" ? "CGST + SGST" : invoice.tax_type === "inter_state" ? "IGST" : "Export (zero-rated)"}</td>
                    <td className="mono">INR {Number(invoice.total_amount ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    <td>
                      <InvoiceDownloadButton invoiceId={invoice.id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
