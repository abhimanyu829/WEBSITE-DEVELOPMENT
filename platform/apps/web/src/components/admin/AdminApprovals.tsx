"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Plus, X } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminApprovals({ approvals }: { approvals: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [action, setAction] = useState("");
  const [targetType, setTargetType] = useState("workspace");
  const [targetId, setTargetId] = useState("");
  const [reason, setReason] = useState("");
  const [pendingId, setPendingId] = useState("");
  const [decision, setDecision] = useState<"approved" | "rejected">("approved");
  const [note, setNote] = useState("");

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

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("create", async () => {
      const result = await apiRequest("/api/admin/approvals", {
        method: "POST",
        body: { action: action.trim(), targetType: targetType.trim(), targetId: targetId.trim(), reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Approval request created. A second admin must decide it.");
    if (ok) {
      setAction("");
      setTargetId("");
      setReason("");
    }
  }

  async function decide(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("decide", async () => {
      const result = await apiRequest(`/api/admin/approvals/${pendingId}`, { method: "POST", body: { decision, note: note.trim() } });
      return { ok: result.ok, error: result.error };
    }, `Approval request ${decision}.`);
    if (ok) {
      setPendingId("");
      setNote("");
    }
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><Plus size={15} style={{ verticalAlign: "-2px" }} /> Request approval</h3>
          <p>Use for sensitive interventions that need a second admin. The requester cannot approve their own request; deciding requires elevated permission.</p>
          <form onSubmit={create} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field"><label htmlFor="ap-action">Action</label><input id="ap-action" className="input mono" value={action} onChange={(event) => setAction(event.target.value)} placeholder="credit_reversal" /></div>
            <div className="form-row">
              <div className="field"><label htmlFor="ap-type">Target type</label><input id="ap-type" className="input mono" value={targetType} onChange={(event) => setTargetType(event.target.value)} placeholder="workspace" /></div>
              <div className="field"><label htmlFor="ap-target">Target id</label><input id="ap-target" className="input mono" value={targetId} onChange={(event) => setTargetId(event.target.value)} /></div>
            </div>
            <div className="field"><label htmlFor="ap-reason">Reason (audited)</label><textarea id="ap-reason" className="textarea" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "create" || action.trim().length < 2 || !targetId.trim() || reason.trim().length < 4}>{busy === "create" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create request</button></div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Decide a request</h3>
          <p>Select a pending request. Note that the creator cannot decide their own request.</p>
          <form onSubmit={decide} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label htmlFor="ap-pending">Pending request</label>
              <select id="ap-pending" className="select" value={pendingId} onChange={(event) => setPendingId(event.target.value)}>
                <option value="">Select a request</option>
                {approvals.filter((row) => row.status === "pending").map((row) => (
                  <option key={String(row.id)} value={String(row.id)}>{text(row.action)} on {text(row.target_type)}/{text(row.target_id)}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ap-decision">Decision</label>
              <select id="ap-decision" className="select" value={decision} onChange={(event) => setDecision(event.target.value as "approved" | "rejected")}>
                <option value="approved">approved</option>
                <option value="rejected">rejected</option>
              </select>
            </div>
            <div className="field"><label htmlFor="ap-note">Note (audited)</label><input id="ap-note" className="input" value={note} onChange={(event) => setNote(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy === "decide" || !pendingId || note.trim().length < 4}>{busy === "decide" ? <Loader2 size={14} className="spin" /> : null} Submit decision</button></div>
          </form>
        </section>
      </div>

      <section className="glass-card">
        <h3>Approval requests</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>When</th><th>Action</th><th>Target</th><th>Reason</th><th>Status</th><th>Requested by</th><th>Events</th></tr></thead>
            <tbody>
              {approvals.map((row) => (
                <tr key={String(row.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{text(row.created_at, "-").slice(0, 19).replace("T", " ")}</td>
                  <td className="mono">{text(row.action)}</td>
                  <td>{text(row.target_type)}/{text(row.target_id)}</td>
                  <td>{text(row.reason)}</td>
                  <td><span className={`badge ${row.status === "approved" ? "success" : row.status === "rejected" ? "danger" : "warn"}`}>{text(row.status)}</span></td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(row.requested_by, "-").slice(0, 14)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{Array.isArray(row.events) ? row.events.length : 0}</td>
                </tr>
              ))}
              {approvals.length === 0 && <tr><td colSpan={7} className="muted">No approval requests yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
