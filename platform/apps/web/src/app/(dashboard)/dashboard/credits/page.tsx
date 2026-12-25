import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { formatDate, formatRelativeTime } from "@getlayers/ui";
import { getAuthContext } from "@/lib/auth";
import { getCreditBalance, listCreditLedger, listCreditPackages, listCreditReservations, listWalletAllocations } from "@/features/credits/credits";
import { listOrgRedemptions } from "@/features/coupons/coupons";
import { CreditPackages } from "@/components/dashboard/CreditPackages";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Credits" };

const WALLET_LABEL: Record<string, string> = {
  plan_credits: "Plan credits",
  purchased_credits: "Purchased credits",
  promotional_credits: "Promotional credits",
};

export default async function CreditsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [balance, ledger, allocations, reservations, packages, redemptions] = await Promise.all([
    getCreditBalance(auth.orgId, auth.userId),
    listCreditLedger(auth.orgId, { limit: 100 }),
    listWalletAllocations(auth.orgId),
    listCreditReservations(auth.orgId, 50),
    listCreditPackages(),
    listOrgRedemptions(auth.orgId, 50),
  ]);

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Credits</span>
          <h1>Credit wallet.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>
            Every AI edit and metered action spends from an append-only credit ledger. Balances are derived from wallet allocations; reversals are compensating ledger entries and are never deletions.
          </p>
        </div>
      </div>

      <div className="usage-grid" style={{ marginBottom: 26 }}>
        <div className="usage-card">
          <div className="usage-card-head"><span>Total balance</span><b>{balance.total.toLocaleString("en-IN")}<small> credits</small></b></div>
        </div>
        <div className="usage-card">
          <div className="usage-card-head"><span>Reserved</span><b>{balance.reserved.toLocaleString("en-IN")}<small> credits</small></b></div>
        </div>
        <div className="usage-card">
          <div className="usage-card-head"><span>Available now</span><b>{balance.available.toLocaleString("en-IN")}<small> credits</small></b></div>
        </div>
        <div className="usage-card">
          <div className="usage-card-head"><span>Ledger entries</span><b>{ledger.length}</b></div>
        </div>
      </div>

      <div className="dash-panels" style={{ marginTop: 0, marginBottom: 26 }}>
        <section className="glass-card">
          <h3>Wallet breakdown</h3>
          <table className="data-table">
            <thead><tr><th>Wallet</th><th>Balance</th><th>Reserved</th><th>Available</th></tr></thead>
            <tbody>
              {balance.wallets.map((wallet) => (
                <tr key={wallet.walletType}>
                  <td>{WALLET_LABEL[wallet.walletType] ?? wallet.walletType}</td>
                  <td>{wallet.balance.toLocaleString("en-IN")}</td>
                  <td>{wallet.reserved.toLocaleString("en-IN")}</td>
                  <td>{wallet.available.toLocaleString("en-IN")}</td>
                </tr>
              ))}
              {balance.wallets.length === 0 && <tr><td colSpan={4} className="muted">No credits yet. Plan credits are granted automatically on your first metered action.</td></tr>}
            </tbody>
          </table>
          <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>Plan credits are granted once per billing period. Purchased credits are never expired by plan changes. Promotional credits may carry an expiry date.</p>
        </section>
        <section className="glass-card">
          <h3>Wallet allocations</h3>
          <table className="data-table">
            <thead><tr><th>Wallet</th><th>Balance</th><th>Expires</th><th>Created</th></tr></thead>
            <tbody>
              {allocations.slice(0, 12).map((row) => (
                <tr key={String(row.id)}>
                  <td>{WALLET_LABEL[text(row.wallet_type)] ?? text(row.wallet_type)}</td>
                  <td>{Number(row.balance ?? 0).toLocaleString("en-IN")}</td>
                  <td>{row.expires_at ? formatDate(String(row.expires_at)) : "Never"}</td>
                  <td>{formatRelativeTime(String(row.created_at ?? ""))}</td>
                </tr>
              ))}
              {allocations.length === 0 && <tr><td colSpan={4} className="muted">No allocations yet.</td></tr>}
            </tbody>
          </table>
        </section>
      </div>

      <section className="glass-card" style={{ marginBottom: 26 }}>
        <h3>Buy credits</h3>
        <p>One-time credit packs are fulfilled only after a Razorpay payment signature is verified. In local demo mode without Razorpay keys, checkout is disabled and no credits are granted.</p>
        <div style={{ marginTop: 16 }}>
          <CreditPackages packages={packages} />
        </div>
      </section>

      <section className="glass-card" style={{ marginBottom: 26 }}>
        <h3>Ledger</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead><tr><th>When</th><th>Operation</th><th>Source</th><th>Wallet</th><th>Amount</th><th>Balance after</th></tr></thead>
            <tbody>
              {ledger.map((entry) => {
                const amount = Number(entry.amount ?? 0);
                return (
                  <tr key={String(entry.id)}>
                    <td style={{ whiteSpace: "nowrap" }}>{formatRelativeTime(String(entry.created_at ?? ""))}</td>
                    <td>
                      <div className="cell-main">{text(entry.operation_type)}</div>
                      <div className="cell-sub mono">{text(entry.operation_id, "-")}</div>
                    </td>
                    <td>{text(entry.source)}</td>
                    <td>{WALLET_LABEL[text(entry.wallet_type)] ?? text(entry.wallet_type)}</td>
                    <td><span className={`badge ${amount < 0 ? "danger" : "success"}`}>{amount > 0 ? "+" : ""}{amount.toLocaleString("en-IN")}</span></td>
                    <td>{entry.remaining === null || entry.remaining === undefined ? "-" : Number(entry.remaining).toLocaleString("en-IN")}</td>
                  </tr>
                );
              })}
              {ledger.length === 0 && <tr><td colSpan={6} className="muted">The ledger is empty.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Reservations</h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Operation</th><th>Amount</th><th>Status</th><th>Created</th></tr></thead>
              <tbody>
                {reservations.slice(0, 15).map((row) => (
                  <tr key={String(row.id)}>
                    <td><span className="cell-main">{text(row.operation_type)}</span><div className="cell-sub mono">{text(row.operation_id)}</div></td>
                    <td>{Number(row.amount ?? 0).toLocaleString("en-IN")}</td>
                    <td><span className={`badge ${row.status === "committed" ? "success" : row.status === "released" ? "" : "info"}`}>{text(row.status)}</span></td>
                    <td>{formatRelativeTime(String(row.created_at ?? ""))}</td>
                  </tr>
                ))}
                {reservations.length === 0 && <tr><td colSpan={4} className="muted">No reservations recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <section className="glass-card">
          <h3>Redemptions</h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>When</th><th>Type</th><th>Status</th><th>Discount / benefit</th></tr></thead>
              <tbody>
                {redemptions.slice(0, 15).map((row) => (
                  <tr key={String(row.id)}>
                    <td>{formatRelativeTime(String(row.created_at ?? ""))}</td>
                    <td>{text(row.benefit_type ?? row.type, "coupon")}</td>
                    <td><span className={`badge ${row.status === "redeemed" ? "success" : row.status === "reversed" ? "danger" : "warn"}`}>{text(row.status)}</span></td>
                    <td>{row.discount_inr ? `Rs ${Number(row.discount_inr).toLocaleString("en-IN")}` : text(row.benefit_value ?? row.amount, "-")}</td>
                  </tr>
                ))}
                {redemptions.length === 0 && <tr><td colSpan={4} className="muted">No coupon redemptions yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
