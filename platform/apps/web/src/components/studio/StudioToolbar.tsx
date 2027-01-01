"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { History, Loader2, LogOut, Play, Plus, RefreshCw, RotateCcw, ShieldCheck, UserRound } from "lucide-react";
import { apiRequest } from "@/lib/api-client";
import { Gate2LaunchButton } from "./Gate2LaunchButton";

interface SessionStatus {
  id: string;
  status: string;
  agentStatus: string;
  workspaceStatus: string | null;
  modelConfigId: string | null;
  riskScore: number;
  permissions: number;
}

export function StudioToolbar({ projectId, projectName, sessionId, modelLabel, previewReady }: { projectId: string; projectName: string; sessionId: string; modelLabel: string; previewReady: boolean }) {
  const router = useRouter();
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingChanges, setPendingChanges] = useState<number | null>(null);

  async function refreshStatus() {
    const result = await apiRequest<{ session: SessionStatus }>(`/api/editor/sessions/${sessionId}/status`);
    if (result.ok && result.data?.session) setStatus(result.data.session);
    const changes = await apiRequest<{ changesets: Array<{ changesetStatus: string; committed: boolean }> }>(`/api/editor/changesets?projectId=${encodeURIComponent(projectId)}`);
    if (changes.ok && changes.data?.changesets) {
      setPendingChanges(changes.data.changesets.filter((cs) => !cs.committed && !["rejected", "expired", "validation_failed"].includes(cs.changesetStatus)).length);
    }
  }

  async function undoLastChange() {
    const changes = await apiRequest<{ changesets: Array<{ id: string; committed: boolean; changesetStatus: string; createdAt: string }> }>(`/api/editor/changesets?projectId=${encodeURIComponent(projectId)}`);
    const latest = changes.ok ? changes.data?.changesets?.find((cs) => cs.committed) : null;
    if (!latest) { setError("No committed revision is available to undo."); return; }
    const reason = window.prompt("Reason for undoing the latest committed revision (a new rollback changeset will be queued)");
    if (!reason || reason.trim().length < 4) return;
    setBusy("undo");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ summary: { id: string } }>(`/api/editor/changesets/${latest.id}/rollback`, { method: "POST", body: { reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not queue the undo/rollback changeset.");
    else { setNotice("Undo queued as a new rollback changeset through validation and approval. History is unchanged."); router.refresh(); }
    setBusy(null);
  }

  useEffect(() => {
    void refreshStatus();
    const timer = window.setInterval(() => void refreshStatus(), 5000);
    return () => window.clearInterval(timer);
  }, [sessionId]);

  async function newSession() {
    setBusy("new");
    setError(null);
    const result = await apiRequest<{ session: { id: string } }>("/api/editor/sessions", { method: "POST", body: { projectId } });
    if (!result.ok) setError(result.error ?? "Could not start a new session.");
    else router.refresh();
    setBusy(null);
  }

  async function terminate() {
    if (!window.confirm("Terminate this editor session? Active agent tasks, terminal requests and previews will stop.")) return;
    setBusy("terminate");
    setError(null);
    const result = await apiRequest(`/api/editor/sessions/${sessionId}/terminate`, { method: "POST", body: { reason: "Ended by user in Studio toolbar" } });
    if (!result.ok) setError(result.error ?? "Could not terminate the session.");
    else router.refresh();
    setBusy(null);
  }

  const current = status?.status ?? "ACTIVE";
  const agent = status?.agentStatus ?? "idle";

  return (
    <div className="glass-card" style={{ padding: "12px 16px", display: "grid", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          <strong style={{ fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{projectName}</strong>
          <span className={`badge ${current === "ACTIVE" ? "success" : current === "TERMINATED" ? "danger" : "warn"}`}>Session: {current}</span>
          <span className="badge info">Agent: {agent}</span>
          <span className="badge">Model: {modelLabel}</span>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refreshStatus()} aria-label="Refresh session status"><RefreshCw size={13} /> Status</button>
          <span className={`badge ${pendingChanges === 0 ? "success" : pendingChanges ? "warn" : ""}`}>{pendingChanges === null ? "Save: synced" : pendingChanges === 0 ? "Saved - no pending changes" : `${pendingChanges} pending change(s)`}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void undoLastChange()} disabled={busy !== null} title="Undo the latest committed revision via a new rollback changeset"><RotateCcw size={13} /> Undo</button>
          <Link href={`/studio/editor/${projectId}/history`} className="btn btn-ghost btn-sm"><History size={13} /> Redo / history</Link>
          <Link href={`/studio/editor/${projectId}/preview`} className="btn btn-ghost btn-sm"><Play size={13} /> Preview</Link>
          <Gate2LaunchButton projectId={projectId} />
          <Link href={`/studio/editor/${projectId}/deployments`} className="btn btn-ghost btn-sm">Deploy</Link>
          <Link href={`/studio/editor/${projectId}/security`} className="btn btn-ghost btn-sm"><ShieldCheck size={13} /> Security</Link>
          <Link href="/dashboard/settings" className="btn btn-ghost btn-sm" aria-label="Account controls"><UserRound size={13} /> Account</Link>
          {current !== "TERMINATED" ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void newSession()} disabled={busy !== null}>
                {busy === "new" ? <Loader2 size={13} className="spin" /> : <Plus size={13} />} New session
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void terminate()} disabled={busy !== null}>
                {busy === "terminate" ? <Loader2 size={13} className="spin" /> : <LogOut size={13} />} End session
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void newSession()} disabled={busy !== null}>
              {busy === "new" ? <Loader2 size={13} className="spin" /> : <Plus size={13} />} Start new session
            </button>
          )}
        </div>
      </div>
      {current === "TERMINATED" && <div className="alert error">Session ended. Start a new session to continue working.</div>}
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 11.5 }} className="faint">
        <span>Preview: {previewReady ? "stream provider configured" : "stream provider not configured (preview pane shows configuration notice)"}</span>
        <span>·</span>
        <span>Agent: {agent}</span>
        <span>·</span>
        <span>Model: {status?.modelConfigId ? `routed (${status.modelConfigId.slice(0, 8)})` : modelLabel}</span>
      </div>
    </div>
  );
}
