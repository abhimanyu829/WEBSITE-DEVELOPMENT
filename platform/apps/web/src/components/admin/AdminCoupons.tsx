"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Loader2, Plus, RotateCcw, Save } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

const COUPON_TYPES = ["percentage_discount", "fixed_amount", "credits", "free_trial_days"] as const;
const RULE_TYPES = ["min_purchase", "first_purchase", "plan_restriction", "usage_limit", "model_restriction", "stacking"];

export function AdminCoupons({
  campaigns,
  coupons,
  redemptions,
}: {
  campaigns: Array<Record<string, unknown>>;
  coupons: Array<Record<string, unknown>>;
  redemptions: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [campaignName, setCampaignName] = useState("");
  const [campaignType, setCampaignType] = useState("promotional");
  const [campaignBudget, setCampaignBudget] = useState("");

  const [couponCode, setCouponCode] = useState("");
  const [couponType, setCouponType] = useState<string>("percentage_discount");
  const [couponValue, setCouponValue] = useState("10");
  const [couponMaxDiscount, setCouponMaxDiscount] = useState("");
  const [couponGlobalLimit, setCouponGlobalLimit] = useState("100");
  const [couponPerUserLimit, setCouponPerUserLimit] = useState("1");
  const [couponPlan, setCouponPlan] = useState("");
  const [couponDuration, setCouponDuration] = useState("");
  const [couponExpires, setCouponExpires] = useState("");
  const [couponFirstPurchase, setCouponFirstPurchase] = useState(false);
  const [couponCampaignId, setCouponCampaignId] = useState("");

  const [ruleCouponId, setRuleCouponId] = useState("");
  const [ruleType, setRuleType] = useState("min_purchase");
  const [ruleConfig, setRuleConfig] = useState('{"amountInr":499}');

  const [reverseOrgId, setReverseOrgId] = useState("");
  const [reverseRedemptionId, setReverseRedemptionId] = useState("");
  const [reverseReason, setReverseReason] = useState("");

  async function call(key: string, fn: () => Promise<{ ok: boolean; error: string | null }>, success: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await fn();
    if (!result.ok) {
      setError(result.error ?? "Action failed.");
      setBusy(null);
      return false;
    }
    setNotice(success);
    setBusy(null);
    router.refresh();
    return true;
  }

  async function createCampaign(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("campaign", async () => {
      const result = await apiRequest("/api/admin/coupons", {
        method: "POST",
        body: {
          action: "upsert_campaign",
          name: campaignName.trim(),
          type: campaignType.trim(),
          ...(campaignBudget.trim() ? { budget: Number(campaignBudget) } : {}),
        },
      });
      return { ok: result.ok, error: result.error };
    }, "Campaign created.");
    if (ok) {
      setCampaignName("");
      setCampaignBudget("");
    }
  }

  async function createCoupon(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("coupon", async () => {
      const result = await apiRequest("/api/admin/coupons", {
        method: "POST",
        body: {
          action: "upsert_coupon",
          code: couponCode.trim().toUpperCase(),
          type: couponType,
          value: Number(couponValue),
          ...(couponMaxDiscount.trim() ? { maxDiscount: Number(couponMaxDiscount) } : {}),
          ...(couponGlobalLimit.trim() ? { globalLimit: Number(couponGlobalLimit) } : {}),
          perUserLimit: Number(couponPerUserLimit) || 1,
          ...(couponPlan.trim() ? { planKey: couponPlan.trim() } : {}),
          ...(couponDuration.trim() ? { durationDays: Number(couponDuration) } : {}),
          ...(couponExpires ? { expiresAt: new Date(couponExpires).toISOString() } : {}),
          ...(couponCampaignId ? { campaignId: couponCampaignId } : {}),
          firstPurchaseOnly: couponFirstPurchase,
        },
      });
      return { ok: result.ok, error: result.error };
    }, `Coupon ${couponCode.trim().toUpperCase()} created.`);
    if (ok) setCouponCode("");
  }

  async function saveRule(event: React.FormEvent) {
    event.preventDefault();
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(ruleConfig) as Record<string, unknown>;
    } catch {
      setError("Rule config must be valid JSON.");
      return;
    }
    const ok = await call("rule", async () => {
      const result = await apiRequest("/api/admin/coupons", {
        method: "POST",
        body: { action: "set_rule", couponId: ruleCouponId, ruleType: ruleType.trim(), config },
      });
      return { ok: result.ok, error: result.error };
    }, "Coupon rule saved.");
    void ok;
  }

  async function disableCoupon(couponId: string) {
    const reason = window.prompt("Reason for disabling this coupon (audited; elevated permission required)");
    if (!reason || reason.trim().length < 4) return;
    await call(`disable:${couponId}`, async () => {
      const result = await apiRequest("/api/admin/coupons", {
        method: "POST",
        body: { action: "disable_coupon", couponId, reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Coupon disabled.");
  }

  async function reverseRedemption(event: React.FormEvent) {
    event.preventDefault();
    if (!window.confirm("Reverse this redemption? The compensating entry is appended to the ledger; history is not edited.")) return;
    const ok = await call("reverse", async () => {
      const result = await apiRequest("/api/admin/coupons", {
        method: "POST",
        body: { action: "reverse_redemption", orgId: reverseOrgId.trim(), redemptionId: reverseRedemptionId.trim(), reason: reverseReason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Redemption reversed with a compensating entry.");
    if (ok) {
      setReverseRedemptionId("");
      setReverseReason("");
    }
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Create campaign</h3>
          <form onSubmit={createCampaign} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field"><label htmlFor="cp-name">Name</label><input id="cp-name" className="input" value={campaignName} onChange={(event) => setCampaignName(event.target.value)} placeholder="Launch week" maxLength={120} /></div>
              <div className="field"><label htmlFor="cp-type">Type</label><input id="cp-type" className="input" value={campaignType} onChange={(event) => setCampaignType(event.target.value)} placeholder="promotional" maxLength={40} /></div>
              <div className="field"><label htmlFor="cp-budget">Budget (INR, optional)</label><input id="cp-budget" className="input" type="number" min={0} value={campaignBudget} onChange={(event) => setCampaignBudget(event.target.value)} /></div>
            </div>
            <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy === "campaign" || campaignName.trim().length < 2}>{busy === "campaign" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Add campaign</button></div>
          </form>
          {campaigns.length > 0 && (
            <div style={{ marginTop: 12 }}>
              {campaigns.map((campaign) => (
                <div key={String(campaign.id)} className="list-row">
                  <div><div className="primary">{text(campaign.name)}</div><div className="secondary">{text(campaign.type)} - budget {text(campaign.budget, "unlimited")} - {text(campaign.status)}</div></div>
                  <span className={`badge ${campaign.status === "active" ? "success" : "warn"}`}>{text(campaign.status)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="glass-card">
          <h3>Create coupon</h3>
          <form onSubmit={createCoupon} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field"><label htmlFor="cc-code">Code</label><input id="cc-code" className="input mono" value={couponCode} onChange={(event) => setCouponCode(event.target.value.toUpperCase())} placeholder="WELCOME10" maxLength={64} /></div>
              <div className="field">
                <label htmlFor="cc-type">Type</label>
                <select id="cc-type" className="select" value={couponType} onChange={(event) => setCouponType(event.target.value)}>
                  {COUPON_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
              </div>
              <div className="field"><label htmlFor="cc-value">Value</label><input id="cc-value" className="input" type="number" min={0} value={couponValue} onChange={(event) => setCouponValue(event.target.value)} /></div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="cc-max">Max discount</label><input id="cc-max" className="input" type="number" min={0} value={couponMaxDiscount} onChange={(event) => setCouponMaxDiscount(event.target.value)} placeholder="Optional" /></div>
              <div className="field"><label htmlFor="cc-global">Global limit</label><input id="cc-global" className="input" type="number" min={0} value={couponGlobalLimit} onChange={(event) => setCouponGlobalLimit(event.target.value)} /></div>
              <div className="field"><label htmlFor="cc-user">Per-user limit</label><input id="cc-user" className="input" type="number" min={1} value={couponPerUserLimit} onChange={(event) => setCouponPerUserLimit(event.target.value)} /></div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="cc-plan">Plan key (optional)</label><input id="cc-plan" className="input mono" value={couponPlan} onChange={(event) => setCouponPlan(event.target.value)} placeholder="pro" /></div>
              <div className="field"><label htmlFor="cc-duration">Duration days (optional)</label><input id="cc-duration" className="input" type="number" min={0} value={couponDuration} onChange={(event) => setCouponDuration(event.target.value)} /></div>
              <div className="field"><label htmlFor="cc-expires">Expires (optional)</label><input id="cc-expires" className="input" type="datetime-local" value={couponExpires} onChange={(event) => setCouponExpires(event.target.value)} /></div>
            </div>
            <div className="form-row">
              <div className="field">
                <label htmlFor="cc-campaign">Campaign</label>
                <select id="cc-campaign" className="select" value={couponCampaignId} onChange={(event) => setCouponCampaignId(event.target.value)}>
                  <option value="">None</option>
                  {campaigns.map((campaign) => <option key={String(campaign.id)} value={String(campaign.id)}>{text(campaign.name)}</option>)}
                </select>
              </div>
              <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
                <input type="checkbox" checked={couponFirstPurchase} onChange={(event) => setCouponFirstPurchase(event.target.checked)} /> First purchase only
              </label>
            </div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "coupon" || couponCode.trim().length < 2}>{busy === "coupon" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create coupon</button></div>
          </form>
        </section>
      </div>

      <section className="glass-card">
        <h3>Coupons</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Code</th><th>Type</th><th>Value</th><th>Used / limit</th><th>Status</th><th>Expires</th><th /></tr></thead>
            <tbody>
              {coupons.map((coupon) => (
                <tr key={String(coupon.id)}>
                  <td className="mono">{text(coupon.code)}</td>
                  <td>{text(coupon.type)}</td>
                  <td>{text(coupon.value)}{coupon.max_discount ? ` (max ${text(coupon.max_discount)})` : ""}</td>
                  <td>{text(coupon.redeemed_count, "0")} / {text(coupon.global_limit, "unlimited")}</td>
                  <td><span className={`badge ${coupon.status === "active" ? "success" : "warn"}`}>{text(coupon.status)}</span></td>
                  <td>{text(coupon.expires_at, "-")}</td>
                  <td>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `disable:${String(coupon.id)}` || coupon.status !== "active"} onClick={() => disableCoupon(String(coupon.id))}>
                      <Ban size={13} /> Disable
                    </button>
                  </td>
                </tr>
              ))}
              {coupons.length === 0 && <tr><td colSpan={7} className="muted">No coupons yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Manage rules</h3>
          <form onSubmit={saveRule} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label htmlFor="cr-coupon">Coupon</label>
              <select id="cr-coupon" className="select" value={ruleCouponId} onChange={(event) => setRuleCouponId(event.target.value)}>
                <option value="">Select a coupon</option>
                {coupons.map((coupon) => <option key={String(coupon.id)} value={String(coupon.id)}>{text(coupon.code)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="cr-type">Rule type</label>
              <select id="cr-type" className="select" value={ruleType} onChange={(event) => setRuleType(event.target.value)}>
                {RULE_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="cr-config">Config JSON</label><textarea id="cr-config" className="textarea mono" rows={2} value={ruleConfig} onChange={(event) => setRuleConfig(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy === "rule" || !ruleCouponId}>{busy === "rule" ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save rule</button></div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Reverse a redemption</h3>
          <p>Creates a compensating ledger/counter entry. Requires elevated permission and a reason.</p>
          <form onSubmit={reverseRedemption} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field"><label htmlFor="rev-org">Workspace ID</label><input id="rev-org" className="input mono" value={reverseOrgId} onChange={(event) => setReverseOrgId(event.target.value)} /></div>
            <div className="field"><label htmlFor="rev-redemption">Redemption</label><select id="rev-redemption" className="select" value={reverseRedemptionId} onChange={(event) => setReverseRedemptionId(event.target.value)}><option value="">Select redemption</option>{redemptions.map((row) => <option key={String(row.id)} value={String(row.id)}>{text(row.code ?? row.coupon_id)} - {text(row.org_id).slice(0, 10)}... - {text(row.status)}</option>)}</select></div>
            <div className="field"><label htmlFor="rev-reason">Reason (audited)</label><input id="rev-reason" className="input" value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-danger btn-sm" disabled={busy === "reverse" || !reverseOrgId.trim() || !reverseRedemptionId || reverseReason.trim().length < 4}>{busy === "reverse" ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} Reverse</button></div>
          </form>
        </section>
      </div>

      <section className="glass-card">
        <h3>Recent redemptions</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 820 }}>
            <thead><tr><th>When</th><th>Workspace</th><th>Coupon</th><th>Benefit</th><th>Status</th></tr></thead>
            <tbody>
              {redemptions.slice(0, 60).map((row) => (
                <tr key={String(row.id)}>
                  <td>{text(row.created_at, "-")}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{text(row.org_id).slice(0, 14)}...</td>
                  <td className="mono">{text(row.code ?? row.coupon_id)}</td>
                  <td>{text(row.benefit_type ?? row.type)} {text(row.benefit_value ?? row.value, "-")}</td>
                  <td><span className={`badge ${row.status === "redeemed" ? "success" : row.status === "reversed" ? "danger" : "warn"}`}>{text(row.status)}</span></td>
                </tr>
              ))}
              {redemptions.length === 0 && <tr><td colSpan={5} className="muted">No redemptions yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
