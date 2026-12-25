"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Loader2, X } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminMaintenance({ windows }: { windows: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [reason, setReason] = useState("");
  const [cancelId, setCancelId] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function schedule(event: React.FormEvent) {
    event.preventDefault();
    setBusy("schedule");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/maintenance", {
      method: "POST",
      body: { action: "schedule", startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString(), reason: reason.trim() },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not schedule maintenance.");
      setBusy(null);
      return;
    }
    setNotice("Maintenance window scheduled. Deployments fail closed while a window is active.");
    setStartsAt("");
    setEndsAt("");
    setReason("");
    setBusy(null);
    router.refresh();
  }

  async function cancel(event: React.FormEvent) {
    event.preventDefault();
    if (!window.confirm("Cancel this maintenance window?")) return;
    setBusy("cancel");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/maintenance", {
      method: "POST",
      body: { action: "cancel", windowId: cancelId, reason: cancelReason.trim() },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not cancel maintenance.");
      setBusy(null);
      return;
    }
    setNotice("Maintenance window cancelled.");
    setCancelId("");
    setCancelReason("");
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><CalendarClock size={15} style={{ verticalAlign: "-2px" }} /> Schedule maintenance</h3>
          <p>During an active window, deployment orchestration fails closed for new builds. Requires elevated permission and a reason.</p>
          <form onSubmit={schedule} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field"><label htmlFor="mw-start">Starts at</label><input id="mw-start" className="input" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></div>
              <div className="field"><label htmlFor="mw-end">Ends at</label><input id="mw-end" className="input" type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} /></div>
            </div>
            <div className="field"><label htmlFor="mw-reason">Reason (audited)</label><input id="mw-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "schedule" || !startsAt || !endsAt || reason.trim().length < 4}>{busy === "schedule" ? <Loader2 size={14} className="spin" /> : <CalendarClock size={14} />} Schedule</button></div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Cancel a window</h3>
          <form onSubmit={cancel} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label htmlFor="mw-cancel">Scheduled window</label>
              <select id="mw-cancel" className="select" value={cancelId} onChange={(event) => setCancelId(event.target.value)}>
                <option value="">Select a window</option>
                {windows.filter((row) => row.status === "scheduled").map((row) => (
                  <option key={String(row.id)} value={String(row.id)}>{text(row.starts_at)} to {text(row.ends_at)}</option>
                ))}
              </select>
            </div>
            <div className="field"><label htmlFor="mw-cancel-reason">Reason (audited)</label><input id="mw-cancel-reason" className="input" value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-danger btn-sm" disabled={busy === "cancel" || !cancelId || cancelReason.trim().length < 4}>{busy === "cancel" ? <Loader2 size={14} className="spin" /> : <X size={14} />} Cancel window</button></div>
          </form>
        </section>
      </div>

      <section className="glass-card">
        <h3>Maintenance windows</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead><tr><th>Starts</th><th>Ends</th><th>Reason</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>
              {windows.map((row) => (
                <tr key={String(row.id)}>
                  <td>{text(row.starts_at, "-")}</td>
                  <td>{text(row.ends_at, "-")}</td>
                  <td>{text(row.reason)}</td>
                  <td><span className={`badge ${row.status === "scheduled" ? "warn" : row.status === "cancelled" ? "danger" : "success"}`}>{text(row.status)}</span></td>
                  <td>{text(row.created_at, "-")}</td>
                </tr>
              ))}
              {windows.length === 0 && <tr><td colSpan={5} className="muted">No maintenance windows scheduled.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
