"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiRequest, text } from "@/lib/api-client";

interface Item {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  priority: number;
  available: boolean;
  healthBadge: string;
  disabledReason: string | null;
  checkboxDisabled: boolean;
}

export function AdminDeploymentTargets({
  items,
  planMatrix,
  availability,
}: {
  items: Item[];
  planMatrix: Array<{ featureKey: string; plans: Array<{ plan: string; enabled: boolean }> }>;
  availability: Record<string, unknown>;
}) {
  const router = useRouter();
  const [state, setState] = useState<Record<string, boolean>>(Object.fromEntries(items.map((item) => [item.key, item.enabled])));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (reason.trim().length < 4) {
      setError("A reason of at least 4 characters is required (audited).");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    for (const item of items) {
      if (state[item.key] === item.enabled) continue;
      const result = await apiRequest("/api/admin/deployment/targets", {
        method: "POST",
        body: { configKey: item.key, isEnabled: state[item.key] === true, reason: reason.trim() },
      });
      if (!result.ok) {
        setError(result.error ?? `Could not update ${item.key}.`);
        setBusy(false);
        return;
      }
    }
    setNotice("Deployment target checklist saved. Next deployment uses the updated routing.");
    setReason("");
    setBusy(false);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/targets/history">Change history</Link>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/targets/simulate">Simulate routing</Link>
      </div>
      <form onSubmit={save} className="glass-card" style={{ display: "grid", gap: 14 }}>
        <h3>Deployment Target Checklist</h3>
        <p className="muted">Both targets may be ticked. Routing order: checklist → plan gating → health/capacity/size → algorithm selection. Each admin change writes audit_logs and requires a reason.</p>
        {items.map((item) => {
          const checked = state[item.key] === true;
          const disabled = !checked && item.checkboxDisabled;
          return (
            <label key={item.key} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: 12, border: "1px solid var(--border)", borderRadius: 10, opacity: disabled ? 0.65 : 1 }}>
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled || busy}
                onChange={(event) => setState((prev) => ({ ...prev, [item.key]: event.target.checked }))}
                aria-label={item.label}
                style={{ marginTop: 3 }}
              />
              <span style={{ display: "grid", gap: 4 }}>
                <strong>{item.label}</strong>
                <span className="muted" style={{ fontSize: 12 }}>{item.description}</span>
                <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span className={`badge ${item.available ? "success" : "warn"}`}>{item.healthBadge}</span>
                  <span className="faint" style={{ fontSize: 11 }}>priority {item.priority}</span>
                  {disabled && item.disabledReason && <span className="badge danger">{item.disabledReason}</span>}
                </span>
              </span>
            </label>
          );
        })}
        <div className="field">
          <label htmlFor="target-reason">Reason (audited, elevated admin required)</label>
          <input id="target-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Shift traffic to self-hosted pool during adapter maintenance" />
        </div>
        <div>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving..." : "Save checklist"}</button>
        </div>
        <div className="muted" style={{ fontSize: 12 }}>
          Healthy sandbox adapters: {text((availability.remoteVmHealthyAdapters as unknown[] | undefined)?.join(", "), "none")} · Eligible servers: {text((availability.selfHostedEligibleServers as unknown[] | undefined)?.join(", "), "none")}
        </div>
      </form>
      <section className="glass-card">
        <h3>Plan allowlist matrix</h3>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Feature key</th><th>free</th><th>starter</th><th>pro</th><th>business (Plus)</th><th>enterprise</th></tr></thead>
            <tbody>
              {planMatrix.map((row) => (
                <tr key={row.featureKey}>
                  <td className="mono">{row.featureKey}</td>
                  {row.plans.map((plan) => <td key={plan.plan}><span className={`badge ${plan.enabled ? "success" : "warn"}`}>{plan.enabled ? "✓" : "✗"}</span></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
