import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowUpRight, Check, ShieldCheck } from "lucide-react";
import { getStore } from "@getlayers/db";
import { formatDate, formatRelativeTime } from "@getlayers/ui";
import { FEATURE_LABELS, getPlan, isAppError, type FeatureKey } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { PricingTable } from "@/components/PricingTable";
import { razorpayConfigured } from "@/lib/services/billing";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Billing & usage" };

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ upgraded?: string }> }) {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const params = await searchParams;
  const store = getStore();
  const [org, entitlements, subscriptions, failedPayments] = await Promise.all([
    store.requireOrg(auth.orgId),
    store.getEntitlements(auth.orgId),
    store.listSubscriptionsForOrg(auth.orgId),
    store.listAuditLogs({ orgId: auth.orgId, action: "billing.payment_failed", limit: 3 }),
  ]);
  const plan = getPlan(org.plan);
  const paymentsLive = razorpayConfigured();

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Billing & usage</span>
          <h1>Plan, usage and payments.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 620 }}>
            Entitlements are materialised from Razorpay webhooks and checked on every AI edit, deploy and MCP call. Manual upgrades below are audited.
          </p>
        </div>
        <Link href="/pricing" className="btn btn-ghost">
          Compare plans <ArrowUpRight size={15} />
        </Link>
      </div>

      {params.upgraded && (
        <div className="alert success" style={{ marginBottom: 20 }}>
          <Check size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
          Your plan has been updated to <strong>{plan.name}</strong>. New limits and features are active immediately.
        </div>
      )}

      {!paymentsLive && (
        <div className="alert info" style={{ marginBottom: 20 }}>
          <ShieldCheck size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
          <span>
            <strong>Payments are in demo mode.</strong> Razorpay keys are not configured, so checkout shows a clearly labelled demo activation and no money is charged. Add <code>RAZORPAY_KEY_ID</code>, <code>RAZORPAY_KEY_SECRET</code> and <code>RAZORPAY_WEBHOOK_SECRET</code> for live UPI/card/netbanking payments.
          </span>
        </div>
      )}

      <div className="dash-panels" style={{ marginTop: 0, marginBottom: 26 }}>
        <section className="glass-card" style={{ background: "radial-gradient(520px 280px at 85% 0%, rgba(191,208,255,.17), transparent 70%), linear-gradient(160deg,#161616,#0a0a0a)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 14, flexWrap: "wrap" }}>
            <div>
              <span className="eyebrow" style={{ marginBottom: 8 }}>Current plan</span>
              <h3 style={{ fontSize: 34, margin: 0, letterSpacing: "-0.05em", fontWeight: 400 }}>{plan.name}</h3>
              <p style={{ marginTop: 8 }}>{plan.description}</p>
            </div>
            <span className={`badge ${org.plan === "free" ? "" : org.plan === "pro" ? "info" : "warn"}`} style={{ height: 30, padding: "0 12px" }}>
              {org.plan_status} · {org.plan_source}
            </span>
          </div>
          <dl className="kv" style={{ marginTop: 22 }}>
            <dt>Price</dt>
            <dd>
              {plan.amountLabel} · {plan.cadenceLabel} (GST inclusive)
            </dd>
            <dt>{org.plan === "enterprise" ? "Access" : "Current period ends"}</dt>
            <dd>{org.plan === "enterprise" ? "Lifetime access" : formatDate(org.plan_current_period_end)}</dd>
            <dt>Billing source</dt>
            <dd>{org.plan_source === "razorpay" ? "Razorpay subscription / order" : org.plan_source === "manual" ? "Manual or demo activation" : "Seeded workspace"}</dd>
            <dt>Payment mode</dt>
            <dd>{paymentsLive ? "Live Razorpay keys configured" : "Demo activation (Razorpay not configured)"}</dd>
          </dl>
        </section>

        <section className="glass-card">
          <h3>Usage this period</h3>
          <div style={{ display: "grid", gap: 14, marginTop: 16 }}>
            {entitlements.map((row) => {
              const label = FEATURE_LABELS[row.feature as FeatureKey] ?? row.feature;
              const isBoolean = row.feature === "mcp_access" || row.feature === "premium_models";
              const pct = isBoolean || row.limit_value <= 0 ? 0 : Math.min(100, Math.round((row.used_value / row.limit_value) * 100));
              return (
                <div key={row.feature}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, marginBottom: 7 }}>
                    <span style={{ fontSize: 13, color: "#d2d2d2" }}>{label}</span>
                    <strong style={{ fontSize: 13, fontWeight: 500 }}>
                      {isBoolean ? (row.limit_value > 0 ? "Included" : "Not included") : `${row.used_value} / ${row.limit_value}`}
                    </strong>
                  </div>
                  {!isBoolean && (
                    <div className={`meter ${pct > 85 ? "warn" : ""}`}>
                      <i style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <p className="faint" style={{ fontSize: 12, marginTop: 16 }}>
            Period ends {formatDate(entitlements[0]?.period_end)}. Counters reset at the start of each UTC month.
          </p>
        </section>
      </div>

      {failedPayments.length > 0 && (
        <div className="alert error" style={{ marginBottom: 20, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <span>
            <strong>Your last payment did not go through.</strong> No access was lost — retry checkout below or use a different payment method. Reference:{" "}
            <code>{failedPayments[0]?.resource_id ?? "payment"}</code>
          </span>
          <a href="#plans" className="btn btn-sm btn-primary" style={{ height: 36 }}>
            Retry checkout
          </a>
        </div>
      )}

      <div className="section-head" id="plans" style={{ marginBottom: 18, scrollMarginTop: 90 }}>
        <div>
          <h2 style={{ fontSize: 32 }}>Change plan</h2>
          <p style={{ marginTop: 6 }}>Upgrades apply immediately. Checkout is verified with Razorpay signatures and webhooks.</p>
        </div>
      </div>
      <PricingTable currentPlan={org.plan} compact />

      <section className="glass-card" style={{ marginTop: 26 }}>
        <h3>Payment history</h3>
        {subscriptions.length === 0 ? (
          <p style={{ marginTop: 8 }}>No payments yet. Your workspace is on the Free plan.</p>
        ) : (
          <div className="table-wrap" style={{ marginTop: 14, border: 0 }}>
            <table className="data-table" style={{ minWidth: 600 }}>
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Cycle</th>
                  <th>Status</th>
                  <th>Period end</th>
                  <th>Reference</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {subscriptions.map((sub) => (
                  <tr key={sub.id}>
                    <td className="cell-main" style={{ textTransform: "capitalize" }}>{sub.plan}</td>
                    <td>{sub.billing_cycle}</td>
                    <td>
                      <span className={`badge ${sub.status === "active" ? "success" : sub.status === "failed" ? "danger" : "warn"}`}>{sub.status}</span>
                    </td>
                    <td>{sub.current_period_end ? formatDate(sub.current_period_end) : "Lifetime"}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{sub.razorpay_payment_id || sub.razorpay_subscription_id || sub.razorpay_order_id || "demo / seeded"}</td>
                    <td>{formatRelativeTime(sub.created_at)}</td>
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
