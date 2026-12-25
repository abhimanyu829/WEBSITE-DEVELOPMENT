import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { getStore } from "@getlayers/db";
import { formatRelativeTime } from "@getlayers/ui";
import { getAuthContext } from "@/lib/auth";
import { getReferralDashboard, listReferralAttributionsForOrg } from "@/features/referrals/referrals";
import { ReferralDisputeForm, ReferralShare } from "@/components/dashboard/ReferralShare";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Referrals" };

export default async function ReferralsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [dashboard, attributions, disputes] = await Promise.all([
    getReferralDashboard(auth.orgId, auth.userId),
    listReferralAttributionsForOrg(auth.orgId),
    getStore().list<Record<string, unknown>>("referral_disputes", { org_id: auth.orgId }, { orderBy: "created_at", ascending: false, limit: 50 }),
  ]);

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Referrals</span>
          <h1>Referrals and rewards.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>
            Share your link, track attributed workspaces and see rewards. Suspicious conversions are held for admin review instead of being paid out automatically.
          </p>
        </div>
      </div>

      <div className="usage-grid" style={{ marginBottom: 26 }}>
        <div className="usage-card"><div className="usage-card-head"><span>Clicks</span><b>{dashboard.clicks}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Conversions</span><b>{dashboard.conversions}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Pending review</span><b>{dashboard.pendingConversions}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Reward credits</span><b>{dashboard.totalRewardCredits.toLocaleString("en-IN")}</b></div></div>
      </div>

      <div className="dash-panels" style={{ marginTop: 0, marginBottom: 26 }}>
        <ReferralShare code={dashboard.code.code} referralUrl={String(dashboard.code.referral_url ?? `/r/${dashboard.code.code}`)} />
        <section className="glass-card">
          <h3>Attributed workspaces</h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Code</th><th>Workspace</th><th>Attributed</th></tr></thead>
              <tbody>
                {attributions.slice(0, 15).map((row) => (
                  <tr key={String(row.id)}>
                    <td className="mono">{text(row.code)}</td>
                    <td className="mono">{text(row.org_id).slice(0, 12)}...</td>
                    <td>{formatRelativeTime(String(row.created_at ?? ""))}</td>
                  </tr>
                ))}
                {attributions.length === 0 && <tr><td colSpan={3} className="muted">No attributed workspaces yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <div className="dash-panels" style={{ marginTop: 0, marginBottom: 26 }}>
        <section className="glass-card">
          <h3>Recent conversions</h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>When</th><th>Order</th><th>Revenue</th><th>Risk</th><th>Status</th></tr></thead>
              <tbody>
                {dashboard.recentConversions.slice(0, 20).map((row) => (
                  <tr key={String(row.id)}>
                    <td>{formatRelativeTime(String(row.created_at ?? ""))}</td>
                    <td className="mono">{text(row.order_id)}</td>
                    <td>Rs {Number(row.revenue ?? 0).toLocaleString("en-IN")}</td>
                    <td>{text(row.risk_score, "0")}</td>
                    <td><span className={`badge ${row.status === "approved" ? "success" : row.status === "rejected" ? "danger" : "warn"}`}>{text(row.status)}</span></td>
                  </tr>
                ))}
                {dashboard.recentConversions.length === 0 && <tr><td colSpan={5} className="muted">No conversions yet. Conversions are recorded on a referred workspace&apos;s first paid purchase.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <section className="glass-card">
          <h3>Rewards</h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Type</th><th>Amount</th><th>Status</th><th>Created</th></tr></thead>
              <tbody>
                {dashboard.rewards.slice(0, 20).map((row) => (
                  <tr key={String(row.id)}>
                    <td>{text(row.reward_type ?? row.type)}</td>
                    <td>{text(row.amount ?? row.credits, "0")}</td>
                    <td><span className={`badge ${row.status === "paid" || row.status === "credited" ? "success" : row.status === "reversed" ? "danger" : "warn"}`}>{text(row.status)}</span></td>
                    <td>{formatRelativeTime(String(row.created_at ?? ""))}</td>
                  </tr>
                ))}
                {dashboard.rewards.length === 0 && <tr><td colSpan={4} className="muted">No rewards yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Open a dispute</h3>
          <p>If a conversion or reward was misclassified, open a dispute for admin review.</p>
          <div style={{ marginTop: 12 }}>
            <ReferralDisputeForm conversions={dashboard.recentConversions} />
          </div>
        </section>
        <section className="glass-card">
          <h3>Your disputes</h3>
          {disputes.length === 0 ? (
            <p className="muted">No disputes opened.</p>
          ) : (
            disputes.map((dispute) => (
              <div key={String(dispute.id)} className="list-row">
                <div>
                  <div className="primary">{text(dispute.reason)}</div>
                  <div className="secondary">{formatRelativeTime(String(dispute.created_at ?? ""))} - {text(dispute.resolution, "Awaiting review")}</div>
                </div>
                <span className={`badge ${dispute.status === "resolved" ? "success" : dispute.status === "rejected" ? "danger" : "warn"}`}>{text(dispute.status)}</span>
              </div>
            ))
          )}
        </section>
      </div>
    </>
  );
}
