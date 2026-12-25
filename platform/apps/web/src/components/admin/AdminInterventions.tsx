"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminInterventions({ interventions }: { interventions: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [action, setAction] = useState("");
  const [targetType, setTargetType] = useState("workspace");
  const [targetId, setTargetId] = useState("");
  const [reason, setReason] = useState("");
  const [metadata, setMetadata] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    let parsedMetadata: Record<string, unknown> | undefined;
    if (metadata.trim()) {
      try {
        parsedMetadata = JSON.parse(metadata) as Record<string, unknown>;
      } catch {
        setError("Metadata must be valid JSON.");
        setBusy(false);
        return;
      }
    }
    const result = await apiRequest("/api/admin/interventions", {
      method: "POST",
      body: {
        action: action.trim(),
        targetType: targetType.trim(),
        targetId: targetId.trim(),
        reason: reason.trim(),
        ...(parsedMetadata ? { metadata: parsedMetadata } : {}),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not record the intervention.");
      setBusy(false);
      return;
    }
    setNotice("Intervention recorded and audited.");
    setAction("");
    setTargetId("");
    setReason("");
    setMetadata("");
    setBusy(false);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card">
        <h3>Record an intervention</h3>
        <p>Manual operational intervention such as a support credit, forced renewal or incident response. Every record is immutable and audited.</p>
        <form onSubmit={submit} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field"><label htmlFor="iv-action">Action</label><input id="iv-action" className="input mono" value={action} onChange={(event) => setAction(event.target.value)} placeholder="manual_credit_adjustment" /></div>
            <div className="field"><label htmlFor="iv-type">Target type</label><input id="iv-type" className="input mono" value={targetType} onChange={(event) => setTargetType(event.target.value)} /></div>
            <div className="field"><label htmlFor="iv-target">Target id</label><input id="iv-target" className="input mono" value={targetId} onChange={(event) => setTargetId(event.target.value)} /></div>
          </div>
          <div className="field"><label htmlFor="iv-reason">Reason (audited)</label><textarea id="iv-reason" className="textarea" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} /></div>
          <div className="field"><label htmlFor="iv-meta">Metadata JSON (optional)</label><input id="iv-meta" className="input mono" value={metadata} onChange={(event) => setMetadata(event.target.value)} placeholder='{"ticket":"SUP-123"}' /></div>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy || action.trim().length < 2 || !targetId.trim() || reason.trim().length < 4}>{busy ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Record intervention</button></div>
        </form>
      </section>

      <section className="glass-card">
        <h3>Intervention log</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>When</th><th>Action</th><th>Target</th><th>Reason</th><th>Actor</th><th>Metadata</th></tr></thead>
            <tbody>
              {interventions.map((row) => (
                <tr key={String(row.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{text(row.created_at, "-").slice(0, 19).replace("T", " ")}</td>
                  <td className="mono">{text(row.action)}</td>
                  <td>{text(row.target_type)}/{text(row.target_id)}</td>
                  <td>{text(row.reason)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(row.actor_user_id, "-").slice(0, 14)}</td>
                  <td className="mono" style={{ fontSize: 11, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{JSON.stringify(row.metadata ?? {})}</td>
                </tr>
              ))}
              {interventions.length === 0 && <tr><td colSpan={6} className="muted">No interventions recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
