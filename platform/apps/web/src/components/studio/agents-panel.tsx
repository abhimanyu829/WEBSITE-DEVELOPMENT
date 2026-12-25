"use client";

import { useState } from "react";
import { Loader2, Play, ShieldAlert } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AgentsPanel({ sessionId, projectId }: { sessionId: string; projectId?: string | null }) {
  const [prompt, setPrompt] = useState("");
  const [parallel, setParallel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [run, setRun] = useState<Record<string, unknown> | null>(null);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    if (prompt.trim().length < 2) {
      setError("Describe what the agents should do.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>("/api/studio/graph/start", {
      method: "POST",
      body: {
        sessionId,
        prompt: prompt.trim(),
        parallel,
        ...(projectId ? { projectId } : {}),
      },
    });
    if (!result.ok) setError(result.error ?? "Could not start the graph run.");
    else {
      setRun(result.data ?? null);
      const state = (result.data?.run as Record<string, unknown> | undefined)?.state;
      setNotice(
        state === "AWAITING_APPROVAL"
          ? "Graph paused for human-in-the-loop approval. Check the interrupt queue, then approve, edit, reject or respond."
          : `Graph run finished with state ${text(state)}. Only the supervisor returns user-facing output.`,
      );
    }
    setBusy(false);
  }

  async function resume(threadId: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>("/api/studio/graph/resume", {
      method: "POST",
      body: { threadId },
    });
    if (!result.ok) setError(`${result.code ? `[${result.code}] ` : ""}${result.error ?? "Could not resume the graph run."}`);
    else {
      setRun((prev) => ({ ...(prev ?? {}), resumed: result.data }));
      setNotice("Graph resumed from the last Postgres checkpoint; completed steps are skipped.");
    }
    setBusy(false);
  }

  async function decide(interruptId: string, decision: "approve" | "edit" | "reject" | "respond") {
    const reason = window.prompt(`Reason for "${decision}" (audited)`);
    if (reason === null) return;
    let editedCall: Record<string, unknown> | undefined;
    let response: string | undefined;
    if (decision === "edit") {
      const raw = window.prompt("Edited tool call JSON ({\"args\": {...}})");
      if (!raw) return;
      try {
        editedCall = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        setError("Edited tool call must be valid JSON.");
        return;
      }
    }
    if (decision === "respond") {
      const textResponse = window.prompt("Response context (respond never approves or denies)");
      if (!textResponse) return;
      response = textResponse;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>(`/api/studio/graph/interrupts/${interruptId}/decision`, {
      method: "POST",
      body: {
        decision,
        reason: reason.trim() || null,
        ...(editedCall ? { editedCall } : {}),
        ...(response ? { response } : {}),
      },
    });
    if (!result.ok) setError(`${result.code ? `[${result.code}] ` : ""}${result.error ?? "Could not submit the decision."}`);
    else {
      setNotice(
        decision === "respond"
          ? "Response recorded; approval remains pending (respond never approves or denies)."
          : `Interrupt ${decision}d. ${decision === "reject" ? "Side-effecting tools are denied." : "Graph resumed from checkpoint."}`,
      );
      const threadId = String(((result.data?.interrupt as Record<string, unknown> | undefined)?.thread_id) ?? (run?.run as Record<string, unknown> | undefined)?.thread_id ?? "");
      if (threadId) await resume(threadId);
    }
    setBusy(false);
  }

  const runRow = (run?.run as Record<string, unknown> | undefined) ?? null;
  const interrupts = Array.isArray(run?.interrupts) ? (run.interrupts as Array<Record<string, unknown>>) : [];
  const pending = interrupts.filter((row) => row.status === "pending");

  return (
    <section className="glass-card">
      <h3><Play size={15} style={{ verticalAlign: "-2px" }} /> Multi-agent graph</h3>
      <p className="faint" style={{ fontSize: 12, marginTop: 4 }}>
        The supervisor routes subtasks to 14 isolated agents. Every tool call is authorized outside the model by the backend policy engine with a task-bound signed token; risky calls require HITL approval and persist checkpoints.
      </p>
      {error && <div className="alert error" style={{ marginTop: 10 }}>{error}</div>}
      {notice && <div className="alert success" style={{ marginTop: 10 }}>{notice}</div>}
      <form onSubmit={start} className="form-grid" style={{ marginTop: 12 }}>
        <div className="field">
          <label htmlFor="gp-prompt">Task</label>
          <textarea id="gp-prompt" className="textarea" rows={2} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Build a landing page and prepare the database migration" />
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
            <input type="checkbox" checked={parallel} onChange={(event) => setParallel(event.target.checked)} /> Parallel sub-agents (Pro+)
          </label>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || prompt.trim().length < 2}>
            {busy ? <Loader2 size={14} className="spin" /> : <Play size={14} />} Start graph run
          </button>
        </div>
      </form>

      {runRow && (
        <div style={{ marginTop: 14 }}>
          <div className="list-row">
            <div>
              <div className="primary mono" style={{ fontSize: 11 }}>thread: {text(runRow.thread_id ?? runRow.threadId)}</div>
              <div className="secondary">state: <span className="badge info">{text(runRow.state)}</span> · task: {text(runRow.task_id ?? runRow.taskId)}</div>
            </div>
            {runRow.state === "AWAITING_APPROVAL" && (
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void resume(String(runRow.thread_id ?? runRow.threadId ?? ""))}>
                Resume from checkpoint
              </button>
            )}
          </div>
          {runRow.output_summary ? <pre className="code-block" style={{ padding: 12, marginTop: 8, whiteSpace: "pre-wrap" }}>{String(runRow.output_summary)}</pre> : null}
          {pending.length > 0 && (
            <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
              <strong style={{ fontSize: 13 }}><ShieldAlert size={14} style={{ verticalAlign: "-2px" }} /> Pending approvals</strong>
              {pending.map((interrupt) => (
                <div key={String(interrupt.id)} className="glass-card" style={{ padding: 12 }}>
                  <div className="primary mono">{text(interrupt.tool_name)} · risk {text(interrupt.risk_score)}</div>
                  <div className="secondary faint" style={{ fontSize: 11 }}>reason: {text(interrupt.reason)}</div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void decide(String(interrupt.id), "approve")}>Approve</button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void decide(String(interrupt.id), "edit")}>Edit</button>
                    <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void decide(String(interrupt.id), "reject")}>Reject</button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void decide(String(interrupt.id), "respond")}>Respond</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
