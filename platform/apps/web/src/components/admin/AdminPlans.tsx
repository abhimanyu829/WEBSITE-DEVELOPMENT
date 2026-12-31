"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Save } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminPlans({
  plans,
  pricing,
  definitions,
  policies,
}: {
  plans: Array<Record<string, unknown>>;
  pricing: Array<Record<string, unknown>>;
  definitions: Array<Record<string, unknown>>;
  policies: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [planKey, setPlanKey] = useState("pro");
  const [name, setName] = useState("Pro");
  const [priceInr, setPriceInr] = useState("999");
  const [interval, setInterval] = useState<"month" | "year">("month");
  const [trialDays, setTrialDays] = useState("0");
  const [limits, setLimits] = useState('{"max_projects":20}');
  const [features, setFeatures] = useState('{"deployments":true}');
  const [reason, setReason] = useState("");
  const [policyFeature, setPolicyFeature] = useState(String(definitions[0]?.feature_key ?? "deployments"));
  const [policyPlan, setPolicyPlan] = useState("pro");
  const [policyEnabled, setPolicyEnabled] = useState(true);
  const [policyLimit, setPolicyLimit] = useState("");
  const [policyReason, setPolicyReason] = useState("");

  async function createVersion(event: React.FormEvent) {
    event.preventDefault();
    setBusy("version");
    setError(null);
    setNotice(null);
    let parsedLimits: Record<string, unknown>;
    let parsedFeatures: Record<string, unknown>;
    try {
      parsedLimits = JSON.parse(limits) as Record<string, unknown>;
      parsedFeatures = JSON.parse(features) as Record<string, unknown>;
    } catch {
      setError("Limits and features must be valid JSON objects.");
      setBusy(null);
      return;
    }
    const result = await apiRequest("/api/admin/plans", {
      method: "POST",
      body: {
        action: "create_version",
        planKey: planKey.trim(),
        name: name.trim(),
        priceInr: Number(priceInr),
        billingInterval: interval,
        trialDays: Number(trialDays),
        limits: parsedLimits,
        features: parsedFeatures,
        reason: reason.trim(),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not create the plan version.");
      setBusy(null);
      return;
    }
    setNotice("New plan version created. Existing subscribers stay on their pinned version until reassigned.");
    setReason("");
    setBusy(null);
    router.refresh();
  }

  async function savePolicy(event: React.FormEvent) {
    event.preventDefault();
    setBusy("policy");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/plans/policies", {
      method: "POST",
      body: {
        featureKey: policyFeature,
        planKey: policyPlan,
        enabled: policyEnabled,
        limitValue: policyLimit.trim() === "" ? null : Number(policyLimit),
        reason: policyReason.trim(),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not update the plan policy.");
      setBusy(null);
      return;
    }
    setNotice(`Policy saved for ${policyFeature} on ${policyPlan}.`);
    setPolicyReason("");
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <section className="glass-card">
        <h3>Plan versions</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 780 }}>
            <thead><tr><th>Plan</th><th>Version</th><th>Name</th><th>Price</th><th>Interval</th><th>Active</th><th>Limits</th></tr></thead>
            <tbody>
              {plans.map((entry) => {
                const plan =
                  entry.current && typeof entry.current === "object"
                    ? (entry.current as Record<string, unknown>)
                    : entry;
                const rowKey = String(plan.id ?? entry.planKey ?? Math.random());
                return (
                  <tr key={rowKey}>
                    <td className="mono">{text(plan.plan_key ?? entry.planKey)}</td>
                    <td>v{text(plan.version, "1")}</td>
                    <td>{text(plan.name)}</td>
                    <td>Rs {Number(plan.price_inr ?? 0).toLocaleString("en-IN")}</td>
                    <td>{text(plan.billing_interval)}</td>
                    <td><span className={`badge ${plan.active !== false ? "success" : ""}`}>{plan.active !== false ? "Active" : "Archived"}</span></td>
                    <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(plan.limits ?? {})}</td>
                  </tr>
                );
              })}
              {plans.length === 0 && <tr><td colSpan={7} className="muted">No plan versions yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Create plan version</h3>
          <p>Creates a new version and archives prior versions of the same plan. Existing subscribers keep their pinned version recorded in subscription events.</p>
          <form onSubmit={createVersion} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field"><label htmlFor="pv-key">Plan key</label><input id="pv-key" className="input mono" value={planKey} onChange={(event) => setPlanKey(event.target.value)} /></div>
              <div className="field"><label htmlFor="pv-name">Name</label><input id="pv-name" className="input" value={name} onChange={(event) => setName(event.target.value)} /></div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="pv-price">Price (INR)</label><input id="pv-price" className="input" type="number" min={0} value={priceInr} onChange={(event) => setPriceInr(event.target.value)} /></div>
              <div className="field">
                <label htmlFor="pv-interval">Interval</label>
                <select id="pv-interval" className="select" value={interval} onChange={(event) => setInterval(event.target.value as "month" | "year")}>
                  <option value="month">month</option>
                  <option value="year">year</option>
                </select>
              </div>
              <div className="field"><label htmlFor="pv-trial">Trial days</label><input id="pv-trial" className="input" type="number" min={0} max={365} value={trialDays} onChange={(event) => setTrialDays(event.target.value)} /></div>
            </div>
            <div className="field"><label htmlFor="pv-limits">Limits JSON</label><textarea id="pv-limits" className="textarea mono" rows={2} value={limits} onChange={(event) => setLimits(event.target.value)} /></div>
            <div className="field"><label htmlFor="pv-features">Features JSON</label><textarea id="pv-features" className="textarea mono" rows={2} value={features} onChange={(event) => setFeatures(event.target.value)} /></div>
            <div className="field"><label htmlFor="pv-reason">Reason (audited)</label><input id="pv-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="At least 4 characters" /></div>
            <div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "version" || reason.trim().length < 4}>
                {busy === "version" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create version
              </button>
            </div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Plan feature policy</h3>
          <p>Per-plan policies are one layer of the feature policy engine. Changing a policy is audited and takes effect on the next request.</p>
          <form onSubmit={savePolicy} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="pp-feature">Feature</label>
                <select id="pp-feature" className="select" value={policyFeature} onChange={(event) => setPolicyFeature(event.target.value)}>
                  {definitions.map((definition) => (
                    <option key={String(definition.feature_key)} value={String(definition.feature_key)}>{text(definition.name ?? definition.feature_key)}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pp-plan">Plan</label>
                <select id="pp-plan" className="select" value={policyPlan} onChange={(event) => setPolicyPlan(event.target.value)}>
                  {["free", "starter", "pro", "business", "enterprise"].map((key) => <option key={key} value={key}>{key}</option>)}
                </select>
              </div>
            </div>
            <div className="form-row">
              <div className="field">
                <label htmlFor="pp-enabled">Enabled</label>
                <select id="pp-enabled" className="select" value={policyEnabled ? "true" : "false"} onChange={(event) => setPolicyEnabled(event.target.value === "true")}>
                  <option value="true">Enabled</option>
                  <option value="false">Disabled</option>
                </select>
              </div>
              <div className="field"><label htmlFor="pp-limit">Limit value (blank = no limit)</label><input id="pp-limit" className="input" type="number" min={0} value={policyLimit} onChange={(event) => setPolicyLimit(event.target.value)} /></div>
            </div>
            <div className="field"><label htmlFor="pp-reason">Reason (audited)</label><input id="pp-reason" className="input" value={policyReason} onChange={(event) => setPolicyReason(event.target.value)} /></div>
            <div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "policy" || policyReason.trim().length < 4}>
                {busy === "policy" ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save policy
              </button>
            </div>
          </form>
        </section>
      </div>

      <section className="glass-card">
        <h3>Current policies</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 700 }}>
            <thead><tr><th>Feature</th><th>Plan</th><th>Enabled</th><th>Limit</th><th>Updated</th></tr></thead>
            <tbody>
              {policies.map((policy) => (
                <tr key={String(policy.id)}>
                  <td className="mono">{text(policy.feature_key)}</td>
                  <td>{text(policy.plan_key)}</td>
                  <td><span className={`badge ${policy.enabled ? "success" : "danger"}`}>{policy.enabled ? "On" : "Off"}</span></td>
                  <td>{policy.limit_value === null || policy.limit_value === undefined ? "No limit" : text(policy.limit_value)}</td>
                  <td>{text(policy.updated_at ?? policy.created_at, "-")}</td>
                </tr>
              ))}
              {policies.length === 0 && <tr><td colSpan={5} className="muted">No plan policies defined.</td></tr>}
            </tbody>
          </table>
        </div>
        {pricing.length > 0 && (
          <>
            <h4 style={{ margin: "18px 0 8px" }}>Plan pricing history</h4>
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Plan</th><th>Price</th><th>Currency</th><th>Created</th></tr></thead>
                <tbody>
                  {pricing.slice(0, 12).map((row) => (
                    <tr key={String(row.id)}>
                      <td className="mono">{text(row.plan_key)}</td>
                      <td>Rs {Number(row.price_inr ?? row.amount ?? 0).toLocaleString("en-IN")}</td>
                      <td>{text(row.currency, "INR")}</td>
                      <td>{text(row.created_at, "-")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
