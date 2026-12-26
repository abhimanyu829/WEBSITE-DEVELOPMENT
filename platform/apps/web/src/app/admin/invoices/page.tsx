import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePlatformAdminPage } from "@/lib/auth";
import { hasSecurityPermission } from "@/lib/security-permissions";
import { formatDate } from "@getlayers/ui";
import { listInvoicesForAdmin } from "@/features/billing/invoices";
import { AdminInvoiceTools } from "@/components/admin/AdminInvoiceTools";
import { InvoiceDownloadButton } from "@/components/dashboard/InvoiceDownloadButton";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin — Invoices" };

export default async function AdminInvoicesPage({ searchParams }: { searchParams: Promise<{ status?: string; search?: string; orgId?: string }> }) {
  const auth = await requirePlatformAdminPage();
  if (!hasSecurityPermission(auth, "invoices.manage")) notFound();
  const params = await searchParams;
  const invoices = await listInvoicesForAdmin({
    status: params.status,
    search: params.search,
    orgId: params.orgId,
    limit: 500,
  });
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Invoices</h1>
          <p>GST invoices issued from company billing settings. PDFs are stored privately and accessed only through 15-minute signed URLs. Void and refund actions require break-glass approval, MFA and an audit reason.</p>
        </div>
        <Link href="/admin/settings/billing" className="btn btn-ghost btn-sm">
          Billing settings
        </Link>
      </div>

      <section className="glass-card" style={{ marginBottom: 18 }}>
        <AdminInvoiceTools />
      </section>

      <section className="glass-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>All invoices</h3>
          <span className="badge info">{invoices.length} invoice{invoices.length === 1 ? "" : "s"}</span>
        </div>
        {invoices.length === 0 ? (
          <p>No invoices match the current filters.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table" style={{ minWidth: 1080 }}>
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Issued</th>
                  <th>Workspace</th>
                  <th>Buyer</th>
                  <th>Status</th>
                  <th>Tax</th>
                  <th>Total</th>
                  <th>PDF / Email</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td className="cell-main">
                      <Link href={`/admin/invoices/${invoice.id}`} className="mono" style={{ fontSize: 12 }}>
                        {invoice.invoice_number}
                      </Link>
                      <div className="cell-sub mono">{invoice.razorpay_payment_id}</div>
                    </td>
                    <td>{formatDate(invoice.issued_at)}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{invoice.org_id}</td>
                    <td>
                      <div className="cell-main">{invoice.buyer_name}</div>
                      <div className="cell-sub">{invoice.buyer_gstin ?? "No GSTIN"}</div>
                    </td>
                    <td>
                      <span className={`badge ${invoice.status === "issued" ? "success" : invoice.status === "void" ? "danger" : "warn"}`}>{invoice.status}</span>
                    </td>
                    <td>{invoice.tax_type}</td>
                    <td className="mono">INR {Number(invoice.total_amount ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    <td>
                      <div style={{ display: "grid", gap: 4 }}>
                        <span className="faint" style={{ fontSize: 11 }}>pdf: {invoice.pdf_status ?? "pending"}</span>
                        <span className="faint" style={{ fontSize: 11 }}>email: {invoice.email_status ?? "pending"}</span>
                      </div>
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <Link href={`/admin/invoices/${invoice.id}`} className="btn btn-ghost btn-sm">Open</Link>
                        <InvoiceDownloadButton invoiceId={invoice.id} endpoint={`/api/admin/invoices/${invoice.id}/pdf`} label="PDF" />
                      </div>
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
