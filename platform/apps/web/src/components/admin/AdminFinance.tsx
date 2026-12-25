"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, RefreshCw, TriangleAlert, Wrench } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface FinanceReport {
  from: string;
  to: string;
  payments: { count: number; grossInr: number; invoicedInr: number; byPlan: Record<string, number>; rows: Array<Record<string, unknown>> };
  creditPurchases: { count: number; creditsGranted: number; reversals: number; rows: Array<Record<string, unknown>> };
  couponDiscounts: { redeemed: number; reversed: number; netDiscountInr: number };
  referralRewards: { creditsIssued: number; cashPending: number; cashPaid: number; reversed: number };
  subscriptionsByStatus: Record<string, number>;
  generatedAt: string;
}

interface ReconciliationView {
  checkedAt: string;
  ok: boolean;
  summary: Record<string, number>;
  discrepancies: Array<Record<string, unknown>>;
  repaired: number;
}

export function AdminFinance({
  report,
  latestReconciliation,
  from,
  to,
}: {
  report: FinanceReport;
  latestReconciliation: ReconciliationView | null;
  from: string;
  to: string;
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<ReconciliationView | null>(null);

  async function reconcile(repair: boolean) {
    if (repair && !window.confirm("Run reconciliation with repair? Missing invoices for verified payment rows will be generated. Elevated permission is required.")) return;
    setBusy(repair ? "repair" : "check");
    setError(null);
    setNotice(null);
    const response = await apiRequest<ReconciliationView>("/api/admin/finance", {
      method: "POST",
      body: { action: "reconcile", repair, reason: reason.trim() },
    });
    if (!response.ok || !response.data) {
      setError(response.error ?? "Reconciliation failed.");
      setBusy(null);
      return;
    }
    setResult(response.data);
    setNotice(response.data.ok ? "Ledger, invoices, coupons and rewards reconcile cleanly." : `${response.data.discrepancies.length} discrepancy(ies) found.`);
    setBusy(null);
    router.refresh();
  }

  function exportCsv() {
    const header = ["subscription_id", "org_id", "plan", "status", "payment_id", "order_id", "amount_inr"];
    const lines = report.payments.rows.map((row) => header.map((key) => JSON.stringify(String(row[key] ?? ""))).join(","));
    const blob = new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `finance-${from.slice(0, 10)}-to-${to.slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const reconciliation = result ?? latestReconciliation;

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <form method="GET" className="glass-card">
        <div className="form-row" style={{ alignItems: "end" }}>
          <div className="field"><label htmlFor="fin-from">From</label><input id="fin-from" name="from" type="date" className="input" defaultValue={from.slice(0, 10)} /></div>
          <div className="field"><label htmlFor="fin-to">To</label><input id="fin-to" name="to" type="date" className="input" defaultValue={to.slice(0, 10)} /></div>
          <button type="submit" className="btn btn-soft btn-sm">Apply range</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv}>Export payments CSV</button>
        </div>
        <p className="faint" style={{ fontSize: 11.5, marginTop: 10 }}>Generated {report.generatedAt} from persisted payment, invoice, ledger, coupon and reward rows. Figures are summed, never estimated.</p>
      </form>

      <div className="usage-grid">
        <div className="usage-card"><div className="usage-card-head"><span>Paid subscriptions</span><b>{report.payments.count}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Gross payments</span><b>Rs {report.payments.grossInr.toLocaleString("en-IN")}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Invoiced</span><b>Rs {report.payments.invoicedInr.toLocaleString("en-IN")}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Net coupon discounts</span><b>Rs {report.couponDiscounts.netDiscountInr.toLocaleString("en-IN")}</b></div></div>
      </div>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Revenue by plan</h3>
          {Object.keys(report.payments.byPlan).length === 0 ? (
            <p className="muted">No payments in this window.</p>
          ) : (
            <div style={{ marginTop: 8 }}>
              {Object.entries(report.payments.byPlan).map(([plan, amount]) => (
                <div key={plan} className="list-row">
                  <div><div className="primary mono">{plan}</div></div>
                  <strong>Rs {Number(amount).toLocaleString("en-IN")}</strong>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="glass-card">
          <h3>Other monetization</h3>
          <dl className="kv">
            <dt>Credit purchases</dt><dd>{report.creditPurchases.count} - {report.creditPurchases.creditsGranted.toLocaleString("en-IN")} credits ({report.creditPurchases.reversals} reversals)</dd>
            <dt>Coupons</dt><dd>{report.couponDiscounts.redeemed} redeemed, {report.couponDiscounts.reversed} reversed</dd>
            <dt>Referral credits issued</dt><dd>{report.referralRewards.creditsIssued.toLocaleString("en-IN")}</dd>
            <dt>Referral cash</dt><dd>Rs {report.referralRewards.cashPending.toLocaleString("en-IN")} pending / Rs {report.referralRewards.cashPaid.toLocaleString("en-IN")} paid ({report.referralRewards.reversed} reversed)</dd>
            {Object.entries(report.subscriptionsByStatus).map(([status, count]) => (
              <div key={status} style={{ display: "contents" }}><dt>Subscriptions {status}</dt><dd>{count}</dd></div>
            ))}
          </dl>
        </section>
      </div>

      <section className="glass-card">
        <h3>Payment rows</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 860 }}>
            <thead><tr><th>Workspace</th><th>Plan</th><th>Status</th><th>Payment</th><th>Order</th><th>Amount</th></tr></thead>
            <tbody>
              {report.payments.rows.map((row, index) => (
                <tr key={`${String(row.paymentId ?? index)}`}>
                  <td className="mono" style={{ fontSize: 11.5 }}>{text(row.orgId).slice(0, 14)}...</td>
                  <td>{text(row.plan)}</td>
                  <td>{text(row.status)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(row.paymentId)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(row.orderId, "-")}</td>
                  <td>Rs {Number(row.amountInr ?? 0).toLocaleString("en-IN")}</td>
                </tr>
              ))}
              {report.payments.rows.length === 0 && <tr><td colSpan={6} className="muted">No payments in this window.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="glass-card">
        <h3><Wrench size={15} style={{ verticalAlign: "-2px" }} /> Reconciliation</h3>
        <p>Checks paid payments against invoices, ledger sums against wallet allocations, coupon counters and paid referral rewards. Repair generates missing invoices and requires elevated permission; every run is logged as an intervention.</p>
        <div className="form-row" style={{ marginTop: 12, alignItems: "end" }}>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="fin-reason">Reason (audited, min 4 chars)</label>
            <input id="fin-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Monthly close reconciliation" />
          </div>
          <button type="button" className="btn btn-soft btn-sm" disabled={busy !== null || reason.trim().length < 4} onClick={() => reconcile(false)}>
            {busy === "check" ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} Run check
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null || reason.trim().length < 4} onClick={() => reconcile(true)}>
            {busy === "repair" ? <Loader2 size={14} className="spin" /> : <Wrench size={14} />} Check & repair
          </button>
        </div>

        {reconciliation && (
          <div style={{ marginTop: 16 }}>
            <div className={`alert ${reconciliation.ok ? "success" : "error"}`}>
              {reconciliation.ok ? <CheckCircle2 size={15} /> : <TriangleAlert size={15} />}
              <span>{reconciliation.ok ? "Reconciliation passed" : `${reconciliation.discrepancies.length} discrepancy(ies)`} - checked {reconciliation.checkedAt}{reconciliation.repaired ? ` - repaired ${reconciliation.repaired}` : ""}</span>
            </div>
            <div className="usage-grid" style={{ marginTop: 12 }}>
              {Object.entries(reconciliation.summary).map(([key, value]) => (
                <div key={key} className="usage-card"><div className="usage-card-head"><span>{key}</span><b>{Number(value).toLocaleString("en-IN")}</b></div></div>
              ))}
            </div>
            {reconciliation.discrepancies.length > 0 && (
              <div className="table-wrap" style={{ marginTop: 12 }}>
                <table className="data-table" style={{ minWidth: 720 }}>
                  <thead><tr><th>Kind</th><th>Entity</th><th>Detail</th></tr></thead>
                  <tbody>
                    {reconciliation.discrepancies.map((row, index) => (
                      <tr key={index}>
                        <td><span className="badge danger">{text(row.area ?? row.kind ?? row.type)}</span></td>
                        <td className="mono" style={{ fontSize: 11.5 }}>{text(row.reference ?? row.entityId ?? row.id ?? row.orgId, "-")}</td>
                        <td>{text(row.detail ?? row.message)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
