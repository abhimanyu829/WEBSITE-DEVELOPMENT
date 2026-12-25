"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ShieldAlert, Undo2 } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminDeployments({
  deployments,
  suspensions,
  rollbacks,
  incidents,
}: {
  deployments: Array<Record<string, unknown>>;
  suspensions: Array<Record<string, unknown>>;
  rollbacks: Array<Record<string, unknown>>;
  incidents: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [targetId, setTargetId] = useState("");
  const [suspendReason, setSuspendReason] = useState("");
  const [liftId, setLiftId] = useState("");
  const [liftReason, setLiftReason] = useState("");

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

  async function suspend(event: React.FormEvent) {
    event.preventDefault();
    const deployment = deployments.find((row) => String(row.id) === targetId);
    if (!deployment) return;
    if (!window.confirm("Suspend this deployment? New builds routed to it will fail closed until lifted.")) return;
    const ok = await call("suspend", async () => {
      const result = await apiRequest("/api/admin/deployments", {
        method: "POST",
        body: { action: "suspend", orgId: String(deployment.org_id), deploymentId: targetId, reason: suspendReason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Deployment suspended. Deployments to this revision now fail closed.");
    if (ok) {
      setTargetId("");
      setSuspendReason("");
    }
  }

  async function lift(event: React.FormEvent) {
    event.preventDefault();
    const suspension = suspensions.find((row) => String(row.id) === liftId);
    if (!suspension) return;
    const ok = await call("lift", async () => {
      const result = await apiRequest("/api/admin/deployments", {
        method: "POST",
        body: { action: "lift", orgId: String(suspension.org_id), suspensionId: liftId, reason: liftReason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Deployment suspension lifted.");
    if (ok) {
      setLiftId("");
      setLiftReason("");
    }
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><ShieldAlert size={15} style={{ verticalAlign: "-2px" }} /> Suspend a deployment</h3>
          <p>Used for abuse or incident response. Suspending blocks new deployments of this revision until lifted. Requires elevated permission and a reason.</p>
          <form onSubmit={suspend} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label htmlFor="ad-target">Deployment</label>
              <select id="ad-target" className="select" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
                <option value="">Select a deployment</option>
                {deployments.slice(0, 100).map((row) => (
                  <option key={String(row.id)} value={String(row.id)}>{text(row.provider)} - {text(row.status)} - {text(row.created_at).slice(0, 19)}</option>
                ))}
              </select>
            </div>
            <div className="field"><label htmlFor="ad-reason">Reason (audited)</label><input id="ad-reason" className="input" value={suspendReason} onChange={(event) => setSuspendReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-danger btn-sm" disabled={busy === "suspend" || !targetId || suspendReason.trim().length < 4}>{busy === "suspend" ? <Loader2 size={14} className="spin" /> : <ShieldAlert size={14} />} Suspend</button></div>
          </form>
        </section>

        <section className="glass-card">
          <h3><Undo2 size={15} style={{ verticalAlign: "-2px" }} /> Lift a suspension</h3>
          <form onSubmit={lift} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label htmlFor="al-target">Active suspension</label>
              <select id="al-target" className="select" value={liftId} onChange={(event) => setLiftId(event.target.value)}>
                <option value="">Select a suspension</option>
                {suspensions.filter((row) => !row.lifted_at).map((row) => (
                  <option key={String(row.id)} value={String(row.id)}>{text(row.reason)} - {text(row.created_at).slice(0, 19)}</option>
                ))}
              </select>
            </div>
            <div className="field"><label htmlFor="al-reason">Reason (audited)</label><input id="al-reason" className="input" value={liftReason} onChange={(event) => setLiftReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy === "lift" || !liftId || liftReason.trim().length < 4}>{busy === "lift" ? <Loader2 size={14} className="spin" /> : null} Lift suspension</button></div>
          </form>
        </section>
      </div>

      <section className="glass-card">
        <h3>Deployments</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>When</th><th>Workspace</th><th>Provider</th><th>Status</th><th>URL</th><th>Revision</th></tr></thead>
            <tbody>
              {deployments.slice(0, 80).map((row) => (
                <tr key={String(row.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{text(row.created_at, "-").slice(0, 19).replace("T", " ")}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{text(row.org_id, "-").slice(0, 13)}...</td>
                  <td>{text(row.provider)}</td>
                  <td><span className={`badge ${row.status === "success" || row.status === "ready" ? "success" : row.status === "failed" ? "danger" : "info"}`}>{text(row.status)}</span></td>
                  <td>{row.url ? <a href={String(row.url)} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{text(row.url).slice(0, 40)}</a> : "-"}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(row.revision_id, "-").slice(0, 12)}</td>
                </tr>
              ))}
              {deployments.length === 0 && <tr><td colSpan={6} className="muted">No deployments yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Recent rollbacks</h3>
          {rollbacks.length === 0 ? <p className="muted">No rollbacks recorded.</p> : rollbacks.slice(0, 12).map((row) => (
            <div key={String(row.id)} className="list-row">
              <div><div className="primary">Rollback to <span className="mono" style={{ fontSize: 11 }}>{text(row.target_deployment_id, "-").slice(0, 12)}</span></div><div className="secondary">{text(row.reason, "-")} - {text(row.created_at, "-")}</div></div>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Deployment incidents</h3>
          {incidents.length === 0 ? <p className="muted">No deployment incidents.</p> : incidents.slice(0, 12).map((row) => (
            <div key={String(row.id)} className="list-row">
              <div><div className="primary">{text(row.title ?? row.summary ?? row.incident_type)}</div><div className="secondary">{text(row.created_at, "-")}</div></div>
              <span className={`badge ${row.status === "resolved" ? "success" : "warn"}`}>{text(row.status, "open")}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
