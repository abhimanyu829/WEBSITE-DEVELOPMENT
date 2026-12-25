"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Activity, Ban, KeyRound, Loader2, RefreshCw } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface Overview {
  graphEnabled?: boolean;
  activeThreads?: Array<Record<string, unknown>>;
  checkpointCount?: number;
  interruptQueue?: Array<Record<string, unknown>>;
  policyDenials?: Array<Record<string, unknown>>;
  denialsByAgent?: Record<string, number>;
  runs?: Array<Record<string, unknown>>;
  policyDecisionCount?: number;
}

export function AdminGraphRuns({ initial }: { initial: Overview }) {
  const router = useRouter();
  const [overview, setOverview] = useState<Overview>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    const result = await apiRequest<Overview>("/api/admin/graph-runs");
    if (result.ok && result.data) setOverview(result.data);
  }

  async function terminate(threadId: string) {
    const reason = window.prompt(`Reason for terminating graph thread ${threadId} (audited)`);
    if (!reason || reason.trim().length < 4) return;
    setBusy(threadId);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ terminated: Record<string, unknown>; verification: Record<string, unknown> }>("/api/admin/graph-runs", {
      method: "POST",
      body: { action: "terminate_thread", threadId, reason: reason.trim() },
    });
    if (!result.ok) setError(result.error ?? "Could not terminate the graph thread.");
    else {
      const verification = result.data?.verification ?? {};
      setNotice(`Thread ${threadId} terminated. Verification: ${text(verification.status)} (event graph_thread_terminated, propagation ${text(verification.propagationMs)}ms, ≤5000ms SLA). Checkpoints marked terminated, pending interrupts cleared and task tokens revoked.`);
      await refresh();
      router.refresh();
    }
    setBusy(null);
  }

  async function rotateKey() {
    const reason = window.prompt("Reason for rotating the task-token signing key (audited)");
    if (!reason || reason.trim().length < 4) return;
    setBusy("rotate");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ rotated: Record<string, unknown> }>("/api/admin/graph-runs", {
      method: "POST",
      body: { action: "rotate_signing_key", reason: reason.trim() },
    });
    if (!result.ok) setError(result.error ?? "Could not rotate the signing key.");
    else {
      setNotice(`Signing key rotated to version ${text(result.data?.rotated.keyVersion)}. Previously issued tokens fail closed.`);
      await refresh();
      router.refresh();
    }
    setBusy(null);
  }

  const activeThreads = overview.activeThreads ?? [];
  const interruptQueue = overview.interruptQueue ?? [];
  const denials = overview.policyDenials ?? [];
  const denialsByAgent = overview.denialsByAgent ?? {};

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void refresh()}><RefreshCw size={13} /> Refresh</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void rotateKey()}>{busy === "rotate" ? <Loader2 size={13} className="spin" /> : <KeyRound size={13} />} Rotate task-token signing key</button>
      </div>
      <div className="usage-grid">
        <div className="usage-card"><div className="usage-card-head"><span>Graph runtime flag</span><b>{overview.graphEnabled === false ? "Off (pipeline default)" : "On"}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Active threads</span><b>{activeThreads.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Checkpoints</span><b>{overview.checkpointCount ?? 0}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Interrupt queue</span><b>{interruptQueue.length}</b></div></div>
      </div>
      <section className="glass-card">
        <h3><Activity size={15} style={{ verticalAlign: "-2px" }} /> Active graph threads</h3>
        {activeThreads.length === 0 ? <p className="muted">No active graph threads. Completed runs remain visible below.</p> : activeThreads.map((thread) => {
          const threadId = String(thread.threadId ?? thread.thread_id ?? "");
          return (
            <div key={threadId} className="list-row">
              <div>
                <div className="primary mono" style={{ fontSize: 11 }}>{threadId}</div>
                <div className="secondary">state: {text(thread.state)} · agent: {text(thread.agentKey)} · task: {text(thread.taskId)} · risk: {text(thread.riskScore)}</div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <span className={`badge ${String(thread.state) === "AWAITING_APPROVAL" ? "warn" : "info"}`}>{text(thread.state)}</span>
                <button type="button" className="btn btn-danger btn-sm" disabled={busy !== null} onClick={() => void terminate(threadId)}>{busy === threadId ? <Loader2 size={13} className="spin" /> : <Ban size={13} />} Terminate</button>
              </div>
            </div>
          );
        })}
      </section>
      <section className="glass-card">
        <h3>Pending HITL interrupt queue</h3>
        {interruptQueue.length === 0 ? <p className="muted">No pending interrupts.</p> : interruptQueue.map((interrupt) => (
          <div key={String(interrupt.id)} className="list-row">
            <div>
              <div className="primary">{text(interrupt.tool_name)} <span className="badge warn">pending</span></div>
              <div className="secondary mono" style={{ fontSize: 11 }}>thread: {text(interrupt.thread_id)} · run: {text(interrupt.run_id)} · risk: {text(interrupt.risk_score)}</div>
            </div>
            <span className="faint">expires {text(interrupt.expires_at)}</span>
          </div>
        ))}
      </section>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Policy denials per agent</h3>
          {Object.keys(denialsByAgent).length === 0 ? <p className="muted">No policy denials recorded.</p> : Object.entries(denialsByAgent).map(([agent, count]) => (
            <div key={agent} className="list-row">
              <div className="primary mono">{agent}</div>
              <span className="badge danger">{count}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Recent PolicyDenied events</h3>
          {denials.length === 0 ? <p className="muted">No denied tool calls.</p> : denials.slice(0, 15).map((decision) => (
            <div key={String(decision.id)} className="list-row">
              <div>
                <div className="primary mono">{text(decision.tool_name)} · {text(decision.agent_key)}</div>
                <div className="secondary">{text(decision.reason_code)} — {text(decision.reason)}</div>
              </div>
              <span className="badge danger">{text(decision.decision)}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
