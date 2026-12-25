"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save, Trash2 } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminSubscriptions({
  subscriptions,
  planKeys,
}: {
  subscriptions: Array<Record<string, unknown>>;
  planKeys: string[];
}) {
  const router = useRouter();
  const [orgId, setOrgId] = useState(String(subscriptions[0]?.orgId ?? ""));
  const [planKey, setPlanKey] = useState(planKeys.find((key) => key === "starter") ?? planKeys[0] ?? "pro");
  const [expiresAt, setExpiresAt] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function assign(event: React.FormEvent) {
    event.preventDefault();
    setBusy("assign");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/subscriptions", {
      method: "POST",
      body: {
        action: "assign_plan",
        orgId,
        planKey,
        reason: reason.trim(),
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not assign the plan. Elevated admin permission is required.");
      setBusy(null);
      return;
    }
    setNotice("Plan assigned and pinned to the latest version. This action is audited.");
    setReason("");
    setBusy(null);
    router.refresh();
  }

  async function clearOverride(sOrgId: string, overrideId: string) {
    const why = window.prompt("Reason for clearing this override (audited, min 4 chars)");
    if (!why || why.trim().length < 4) return;
    setBusy(`clear:${overrideId}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/subscriptions", {
      method: "POST",
      body: { action: "clear_override", orgId: sOrgId, overrideId, reason: why.trim() },
    });
    if (!result.ok) setError(result.error ?? "Could not clear the override.");
    else setNotice("Subscription override cleared.");
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <section className="glass-card">
        <h3>Assign or override a plan</h3>
        <p>Assignments are recorded as a plan version pin event. Plans outside the core free/pro/enterprise set are stored as subscription overrides without touching the Phase 3 org plan column. Elevated admin permission and a reason are required.</p>
        <form onSubmit={assign} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field">
              <label htmlFor="sub-org">Workspace</label>
              <select id="sub-org" className="select" value={orgId} onChange={(event) => setOrgId(event.target.value)}>
                {subscriptions.map((sub) => (
                  <option key={String(sub.orgId)} value={String(sub.orgId)}>{text(sub.name)} ({text(sub.slug)}) - {text(sub.effectivePlan)}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="sub-plan">Plan</label>
              <select id="sub-plan" className="select" value={planKey} onChange={(event) => setPlanKey(event.target.value)}>
                {planKeys.map((key) => <option key={key} value={key}>{key}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="sub-expires">Expires (optional)</label>
              <input id="sub-expires" className="input" type="datetime-local" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="sub-reason">Reason (audited)</label>
            <input id="sub-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Support ticket, sales contract, etc." />
          </div>
          <div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "assign" || !orgId || reason.trim().length < 4}>
              {busy === "assign" ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Assign plan
            </button>
          </div>
        </form>
      </section>

      <section className="glass-card">
        <h3>Workspace subscriptions</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 940 }}>
            <thead><tr><th>Workspace</th><th>Base plan</th><th>Effective plan</th><th>Pinned / latest version</th><th>Source</th><th>Period end</th><th>Override</th><th /></tr></thead>
            <tbody>
              {subscriptions.map((sub) => {
                const override = (sub.override ?? null) as Record<string, unknown> | null;
                return (
                  <tr key={String(sub.orgId)}>
                    <td><div className="cell-main">{text(sub.name)}</div><div className="cell-sub mono">{text(sub.slug)}</div></td>
                    <td>{text(sub.basePlan)}</td>
                    <td><span className="badge info">{text(sub.effectivePlan)}</span></td>
                    <td>{text(sub.pinnedVersion, "-")} / {text(sub.latestVersion, "-")}</td>
                    <td>{text(sub.planSource)}</td>
                    <td>{text(sub.periodEnd, "-")}</td>
                    <td>
                      {override ? (
                        <div>
                          <span className="badge warn">{text(override.plan_key)}</span>
                          <div className="cell-sub">{text(override.expires_at, "no expiry")}</div>
                        </div>
                      ) : "-"}
                    </td>
                    <td>
                      {override && (
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `clear:${String(override.id)}`} onClick={() => clearOverride(String(sub.orgId), String(override.id))}>
                          <Trash2 size={13} /> Clear
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {subscriptions.length === 0 && <tr><td colSpan={8} className="muted">No workspaces found.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
