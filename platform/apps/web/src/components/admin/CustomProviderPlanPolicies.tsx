"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest, text } from "@/lib/api-client";

type PlanKey = "free" | "starter" | "pro" | "plus" | "enterprise";
interface Row {
  providerKey: string;
  displayName: string;
  policies: Record<string, { isAllowed: boolean; maxRequestsPerMonth: number | null; maxTokensPerRequest: number | null; allowedModelIds: string[] }>;
}

const PLANS: Array<{ key: PlanKey; label: string }> = [
  { key: "free", label: "Free" },
  { key: "starter", label: "Starter" },
  { key: "pro", label: "Pro" },
  { key: "plus", label: "Plus" },
  { key: "enterprise", label: "Enterprise" },
];

export function CustomProviderPlanPolicies({ rows }: { rows: Array<{ providerKey: string; displayName: string; policies: Record<string, Record<string, unknown>> }> }) {
  const router = useRouter();
  const initial: Row[] = rows.map((row) => ({
    providerKey: row.providerKey,
    displayName: row.displayName,
    policies: Object.fromEntries(PLANS.map((plan) => {
      const policy = (row.policies[plan.key] ?? (plan.key === "plus" ? row.policies.business : undefined) ?? {}) as Record<string, unknown>;
      return [plan.key, {
        isAllowed: policy.is_allowed === true || policy.isAllowed === true,
        maxRequestsPerMonth: (policy.max_requests_per_month ?? policy.maxRequestsPerMonth ?? null) as number | null,
        maxTokensPerRequest: (policy.max_tokens_per_request ?? policy.maxTokensPerRequest ?? null) as number | null,
        allowedModelIds: (policy.allowed_model_ids ?? policy.allowedModelIds ?? []) as string[],
      }];
    })),
  }));
  const [state, setState] = useState(initial);
  const [reasonByProvider, setReasonByProvider] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function update(providerKey: string, planKey: PlanKey, patch: Partial<Row["policies"][string]>) {
    setState((prev) => prev.map((row) => row.providerKey === providerKey ? { ...row, policies: { ...row.policies, [planKey]: { ...row.policies[planKey]!, ...patch } } } : row));
  }

  async function save(row: Row) {
    const reason = (reasonByProvider[row.providerKey] ?? "").trim();
    if (reason.length < 4) {
      setError("Enter a reason (at least 4 characters) before saving plan policies.");
      return;
    }
    setBusy(row.providerKey);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/models/providers/plan-policies", {
      method: "POST",
      body: {
        providerKey: row.providerKey,
        reason,
        policies: PLANS.map((plan) => ({
          planKey: plan.key,
          isAllowed: row.policies[plan.key]!.isAllowed,
          maxRequestsPerMonth: row.policies[plan.key]!.maxRequestsPerMonth,
          maxTokensPerRequest: row.policies[plan.key]!.maxTokensPerRequest,
          allowedModelIds: row.policies[plan.key]!.allowedModelIds,
        })),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not save plan policies.");
      setBusy(null);
      return;
    }
    setNotice(`Plan policies updated for ${row.providerKey}.`);
    setBusy(null);
    router.refresh();
  }

  if (state.length === 0) return <div className="glass-card"><p className="muted">No custom providers yet. Add a provider first.</p></div>;

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      {state.map((row) => (
        <section key={row.providerKey} className="glass-card" style={{ display: "grid", gap: 12 }}>
          <h3>{row.displayName} <span className="mono faint" style={{ fontSize: 12 }}>{row.providerKey}</span></h3>
          <div className="table-wrap">
            <table className="data-table" style={{ minWidth: 980 }}>
              <thead><tr><th>Plan</th><th>Allowed</th><th>Max requests / month</th><th>Max tokens / request</th><th>Allowed model IDs (comma separated; empty = all)</th></tr></thead>
              <tbody>
                {PLANS.map((plan) => {
                  const p = row.policies[plan.key]!;
                  return (
                    <tr key={plan.key}>
                      <td><strong>{plan.label}</strong> <span className="mono faint" style={{ fontSize: 11 }}>{plan.key}</span></td>
                      <td><input type="checkbox" checked={p.isAllowed} onChange={(e) => update(row.providerKey, plan.key, { isAllowed: e.target.checked })} aria-label={`${plan.label} allowed`} /></td>
                      <td><input className="input" style={{ width: 120 }} type="number" min={0} value={p.maxRequestsPerMonth ?? ""} placeholder="unlimited" onChange={(e) => update(row.providerKey, plan.key, { maxRequestsPerMonth: e.target.value === "" ? null : Number(e.target.value) })} /></td>
                      <td><input className="input" style={{ width: 140 }} type="number" min={1} value={p.maxTokensPerRequest ?? ""} placeholder="provider default" onChange={(e) => update(row.providerKey, plan.key, { maxTokensPerRequest: e.target.value === "" ? null : Number(e.target.value) })} /></td>
                      <td><input className="input" value={p.allowedModelIds.join(", ")} placeholder="all models" onChange={(e) => update(row.providerKey, plan.key, { allowedModelIds: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="form-grid">
            <div className="field">
              <label htmlFor={`reason-${row.providerKey}`}>Reason (audited)</label>
              <input id={`reason-${row.providerKey}`} className="input" value={reasonByProvider[row.providerKey] ?? ""} onChange={(e) => setReasonByProvider((prev) => ({ ...prev, [row.providerKey]: e.target.value }))} placeholder="e.g. Enable Groq for Pro and Plus plans" />
            </div>
          </div>
          <div><button type="button" className="btn btn-primary" disabled={busy === row.providerKey} onClick={() => void save(row)}>Save {text(row.displayName)} policies</button></div>
        </section>
      ))}
    </div>
  );
}
