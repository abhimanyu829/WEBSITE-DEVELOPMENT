import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { formatDate, formatRelativeTime } from "@getlayers/ui";
import { getAuthContext } from "@/lib/auth";
import { listOrgRedemptions, listPublicCoupons } from "@/features/coupons/coupons";
import { CouponValidator } from "@/components/dashboard/CouponTools";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Rewards & coupons" };

const TYPE_LABEL: Record<string, string> = {
  percentage_discount: "Percentage off",
  fixed_amount: "Fixed amount off",
  credits: "Bonus credits",
  free_trial_days: "Free trial extension",
};

export default async function RewardsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [coupons, redemptions] = await Promise.all([listPublicCoupons(), listOrgRedemptions(auth.orgId, 100)]);

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Rewards</span>
          <h1>Coupons and redemptions.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>
            Active public coupons, your redemption history and a validator. Redemption counters are claimed atomically so limited codes cannot be oversubscribed.
          </p>
        </div>
      </div>

      <div style={{ marginBottom: 26 }}>
        <CouponValidator />
      </div>

      <section className="glass-card" style={{ marginBottom: 26 }}>
        <h3>Available coupons</h3>
        {coupons.length === 0 ? (
          <p className="muted">No public coupons are active right now.</p>
        ) : (
          <div className="three-col" style={{ marginTop: 14 }}>
            {coupons.map((coupon) => (
              <div key={String(coupon.id)} className="quick-tile" style={{ cursor: "default", display: "grid", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                  <strong className="mono" style={{ fontSize: 16 }}>{text(coupon.code)}</strong>
                  <span className="badge info">{TYPE_LABEL[text(coupon.type)] ?? text(coupon.type)}</span>
                </div>
                <span>
                  {coupon.type === "percentage_discount"
                    ? `${Number(coupon.value ?? 0)}% off${coupon.max_discount ? ` up to Rs ${Number(coupon.max_discount).toLocaleString("en-IN")}` : ""}`
                    : coupon.type === "fixed_amount"
                      ? `Rs ${Number(coupon.value ?? 0).toLocaleString("en-IN")} off`
                      : coupon.type === "credits"
                        ? `${Number(coupon.value ?? 0).toLocaleString("en-IN")} credits`
                        : `${Number(coupon.value ?? 0)} free trial days`}
                </span>
                <span className="faint" style={{ fontSize: 12 }}>
                  {typeof coupon.metadata === "object" && coupon.metadata && "description" in coupon.metadata ? String((coupon.metadata as Record<string, unknown>).description ?? "") : "Apply at checkout or validate first."}
                  {coupon.expires_at ? ` Expires ${formatDate(String(coupon.expires_at))}.` : ""}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="glass-card">
        <h3>Redemption history</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 720 }}>
            <thead><tr><th>When</th><th>Coupon</th><th>Benefit</th><th>Discount / value</th><th>Status</th></tr></thead>
            <tbody>
              {redemptions.map((row) => (
                <tr key={String(row.id)}>
                  <td>{formatRelativeTime(String(row.created_at ?? ""))}</td>
                  <td className="mono">{text(row.code ?? row.coupon_id)}</td>
                  <td>{TYPE_LABEL[text(row.benefit_type ?? row.type)] ?? text(row.benefit_type ?? row.type)}</td>
                  <td>{row.discount_inr ? `Rs ${Number(row.discount_inr).toLocaleString("en-IN")}` : text(row.benefit_value ?? row.value, "-")}</td>
                  <td><span className={`badge ${row.status === "redeemed" ? "success" : row.status === "reversed" ? "danger" : "warn"}`}>{text(row.status)}</span></td>
                </tr>
              ))}
              {redemptions.length === 0 && <tr><td colSpan={5} className="muted">No redemptions yet. Enter a coupon code during checkout.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
