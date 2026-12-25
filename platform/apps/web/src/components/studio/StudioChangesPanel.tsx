"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, RotateCcw, X } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface ChangesetSummary {
  id: string;
  projectId: string;
  changesetStatus: string;
  taskType: string;
  taskTypes: string[];
  approvalLevel: number;
  changeSummary: string | null;
  sanitizedSummary: string | null;
  validationStatus: string;
  approvalStatus: string;
  securityStatus: string;
  validationSteps: Array<{ step: string; status: string }>;
  changedFileCount: number;
  databaseMigrationCount: number;
  committed: boolean;
  createdAt: string;
  expiresAt: string | null;
}

export function StudioChangesPanel({ projectId, initialChangesets = [] }: { projectId: string; initialChangesets?: ChangesetSummary[] }) {
  const [changesets, setChangesets] = useState<ChangesetSummary[]>(initialChangesets);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await apiRequest<{ changesets: ChangesetSummary[] }>(`/api/editor/changesets?projectId=${encodeURIComponent(projectId)}`);
    if (result.ok && result.data?.changesets) setChangesets(result.data.changesets);
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function approve(id: string) {
    setBusy(`approve:${id}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest(`/api/editor/changesets/${id}/approve`, { method: "POST", body: { note: "Approved in Studio" } });
    if (!result.ok) setError(result.error ?? "Could not approve the changeset.");
    else setNotice("Changeset approved and committed as a new revision.");
    setBusy(null);
    await load();
  }

  async function reject(id: string) {
    const note = window.prompt("Reason for rejecting this changeset");
    if (!note || note.trim().length < 2) return;
    setBusy(`reject:${id}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest(`/api/editor/changesets/${id}/reject`, { method: "POST", body: { note: note.trim() } });
    if (!result.ok) setError(result.error ?? "Could not reject the changeset.");
    else setNotice("Changeset rejected.");
    setBusy(null);
    await load();
  }

  async function rollback(id: string) {
    const reason = window.prompt("Reason for rolling back to this revision (a new changeset will be created)");
    if (!reason || reason.trim().length < 4) return;
    setBusy(`rollback:${id}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ summary: ChangesetSummary }>(`/api/editor/changesets/${id}/rollback`, { method: "POST", body: { reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not create the rollback changeset.");
    else setNotice("Rollback changeset created and queued for validation/approval. Existing revisions remain in history.");
    setBusy(null);
    await load();
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      {changesets.length === 0 ? (
        <div className="empty-state"><h3>No changesets yet</h3><p>Ask the agent to make a change in the main Studio workspace.</p></div>
      ) : (
        changesets.map((changeset) => (
          <section key={changeset.id} className="glass-card">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "start" }}>
              <div>
                <h3 style={{ margin: 0 }}>Changeset {changeset.id.slice(0, 8)}</h3>
                <p style={{ margin: "6px 0 0" }}>
                  <span className={`badge ${changeset.committed ? "success" : changeset.changesetStatus === "validation_failed" || changeset.changesetStatus === "rejected" ? "danger" : "warn"}`}>{changeset.changesetStatus}</span>{" "}
                  <span className="badge info">Level {changeset.approvalLevel}</span>{" "}
                  <span className="badge">Validation: {changeset.validationStatus}</span>{" "}
                  <span className={`badge ${changeset.securityStatus === "passed" ? "success" : changeset.securityStatus === "failed" ? "danger" : ""}`}>Security: {changeset.securityStatus}</span>
                </p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {(changeset.changesetStatus === "ready_for_approval" || changeset.changesetStatus === "awaiting_admin_approval") && changeset.approvalLevel < 4 && (
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void approve(changeset.id)}>
                    {busy === `approve:${changeset.id}` ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Approve &amp; commit
                  </button>
                )}
                {changeset.changesetStatus === "awaiting_admin_approval" && <span className="badge warn">Pending administrator approval</span>}
                {!changeset.committed && !["rejected", "validation_failed", "expired"].includes(changeset.changesetStatus) && (
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void reject(changeset.id)}><X size={13} /> Reject</button>
                )}
                {changeset.committed && (
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void rollback(changeset.id)}>
                    {busy === `rollback:${changeset.id}` ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />} Roll back to this revision
                  </button>
                )}
              </div>
            </div>
            <p style={{ margin: "10px 0 0", fontSize: 13 }}>{changeset.sanitizedSummary ?? changeset.changeSummary ?? "No summary available."}</p>
            <p className="faint" style={{ fontSize: 12, margin: "8px 0 0" }}>{changeset.changedFileCount} file(s) changed, {changeset.databaseMigrationCount} migration(s). Capabilities: {changeset.taskTypes.join(", ") || changeset.taskType}. No file contents or code diffs are shown.</p>
            {changeset.validationSteps.length > 0 && (
              <details style={{ marginTop: 10 }}>
                <summary className="faint" style={{ fontSize: 12, cursor: "pointer" }}>Validation report ({changeset.validationSteps.length} steps)</summary>
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 8 }}>
                  {changeset.validationSteps.map((step) => (
                    <span key={step.step} className={`badge ${step.status === "passed" ? "success" : step.status === "failed" ? "danger" : ""}`} style={{ fontSize: 10.5 }}>{step.step}: {step.status}</span>
                  ))}
                </div>
              </details>
            )}
          </section>
        ))
      )}
    </div>
  );
}

export function StudioChangesetDetail({ changesetId, projectId }: { changesetId: string; projectId: string }) {
  const [summary, setSummary] = useState<ChangesetSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const result = await apiRequest<{ summary: ChangesetSummary }>(`/api/editor/changesets/${changesetId}/summary`);
      if (!result.ok) setError(result.error ?? "Could not load changeset summary.");
      else setSummary(result.data?.summary ?? null);
    })();
  }, [changesetId]);
  if (error) return <div className="alert error">{error}</div>;
  if (!summary) return <p className="muted">Loading changeset summary...</p>;
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <section className="glass-card">
        <h3>Changeset {summary.id.slice(0, 8)} - {summary.changesetStatus}</h3>
        <p>{summary.sanitizedSummary ?? summary.changeSummary ?? "No summary."}</p>
        <dl className="kv">
          <dt>Approval level</dt><dd>{summary.approvalLevel}</dd>
          <dt>Validation</dt><dd>{summary.validationStatus}</dd>
          <dt>Security</dt><dd>{summary.securityStatus}</dd>
          <dt>Files changed</dt><dd>{summary.changedFileCount} ({summary.databaseMigrationCount} migration(s))</dd>
          <dt>Capabilities</dt><dd>{summary.taskTypes.join(", ") || summary.taskType}</dd>
        </dl>
        {summary.validationSteps.length > 0 && (
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 12 }}>
            {summary.validationSteps.map((step) => <span key={step.step} className={`badge ${step.status === "passed" ? "success" : step.status === "failed" ? "danger" : ""}`}>{step.step}: {step.status}</span>)}
          </div>
        )}
      </section>
      <StudioChangesPanel projectId={projectId} initialChangesets={[summary]} />
    </div>
  );
}
