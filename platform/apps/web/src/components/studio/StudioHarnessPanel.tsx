"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Loader2, Pause, Play, RotateCw, Send, ShieldAlert, Square, XCircle } from "lucide-react";

interface HarnessToolCallView {
  toolCallId: string;
  toolId: string;
  category: string;
  risk: string;
  status: string;
  policyResult: string;
  argsSummary: Record<string, unknown>;
  resultSummary: string | null;
  errorCode: string | null;
  durationMs: number | null;
}

interface HarnessRequirementView {
  index?: number;
  description: string;
  status?: string;
  passed?: boolean;
  detail?: string | null;
}

interface HarnessEventView {
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string | null;
}

interface HarnessRunView {
  id: string;
  state: string;
  terminal: boolean;
  prompt: string;
  permissionMode: string;
  summary: string | null;
  error: string | null;
  plan: { steps?: Array<{ turn?: number; summary?: string; tools?: string[]; final?: boolean }> };
  requirements: HarnessRequirementView[];
  toolCalls: HarnessToolCallView[];
  events: HarnessEventView[];
  approvals: Array<{ id: string; toolCallId: string; toolId: string; risk: string; reason: string; status: string; argsSummary: Record<string, unknown> }>;
  pendingApproval: { toolCallId: string; toolId: string; risk: string; reason: string; argsSummary: Record<string, unknown> } | null;
  changedPaths: string[];
  tokenInput: number;
  tokenOutput: number;
  turnCount: number;
  toolCallCount: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string | null;
}

function stateBadgeClass(state: string): string {
  if (state === "COMPLETED") return "success";
  if (state === "PARTIALLY_COMPLETED" || state === "AWAITING_APPROVAL" || state === "PAUSED") return "warn";
  if (state === "FAILED" || state === "CANCELLED") return "danger";
  if (state === "REPAIRING") return "info";
  return "info";
}

export function StudioHarnessPanel({ projectId, onWorkspaceChanged }: { projectId: string; onWorkspaceChanged?: () => void }) {
  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState<"plan" | "workspace_auto" | "advanced">("workspace_auto");
  const [engine, setEngine] = useState<"builtin" | "configured">("builtin");
  const [run, setRun] = useState<HarnessRunView | null>(null);
  const [runs, setRuns] = useState<HarnessRunView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const streamAbort = useRef<AbortController | null>(null);
  const pollTimer = useRef<number | null>(null);

  const refreshRun = useCallback(async (runId: string) => {
    const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/harness/runs/${encodeURIComponent(runId)}`, { cache: "no-store" });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) return null;
    const next = json.data?.run as HarnessRunView | undefined;
    if (next) setRun(next);
    return next ?? null;
  }, [projectId]);

  const loadRuns = useCallback(async () => {
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/harness/runs`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (response.ok && Array.isArray(json.data?.runs)) setRuns(json.data.runs as HarnessRunView[]);
    } catch {
      // recent run list is best-effort
    }
  }, [projectId]);

  useEffect(() => {
    void loadRuns();
    return () => {
      streamAbort.current?.abort();
      if (pollTimer.current) window.clearTimeout(pollTimer.current);
    };
  }, [loadRuns]);

  const trackRun = useCallback((runId: string) => {
    streamAbort.current?.abort();
    const controller = new AbortController();
    streamAbort.current = controller;
    void (async () => {
      let lastSeq = 0;
      let first = true;
      try {
        const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/harness/runs/${encodeURIComponent(runId)}/stream?after=${lastSeq}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok || !response.body) return;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx = buffer.indexOf("\n\n");
          while (idx >= 0) {
            const raw = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const eventMatch = /^event:\s*(.+)$/m.exec(raw);
            const idMatch = /^id:\s*(\d+)$/m.exec(raw);
            const dataMatch = /^data:\s*(.+)$/m.exec(raw);
            if (idMatch?.[1]) lastSeq = Math.max(lastSeq, Number(idMatch[1]));
            if (eventMatch?.[1] === "done") {
              await refreshRun(runId);
              await loadRuns();
              onWorkspaceChanged?.();
            } else if (dataMatch && first) {
              first = false;
              await refreshRun(runId);
            } else if (dataMatch && eventMatch?.[1] === "harness.event") {
              try {
                const parsed = JSON.parse(dataMatch[1] ?? "{}") as { type?: string };
                if (parsed.type && /run\.|tool\.|approval|requirement\.verified/.test(parsed.type)) await refreshRun(runId);
              } catch {
                await refreshRun(runId);
              }
            }
            idx = buffer.indexOf("\n\n");
          }
        }
      } catch {
        // stream closed or component unmounted
      }
    })();
  }, [projectId, refreshRun, loadRuns, onWorkspaceChanged]);

  async function startRun(overridePrompt?: string) {
    const text = (overridePrompt ?? prompt).trim();
    if (text.length < 2 || busy) return;
    setBusy("start");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/harness/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: text, permissionMode: mode, modelAdapter: engine }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not start the harness run.");
        return;
      }
      const created = json.data.run as HarnessRunView;
      setRun(created);
      if (!overridePrompt) setPrompt("");
      trackRun(created.id);
      await loadRuns();
    } catch {
      setError("Network error while starting the harness run.");
    } finally {
      setBusy(null);
    }
  }

  async function control(action: "cancel" | "pause" | "resume") {
    if (!run || busy) return;
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/harness/runs/${encodeURIComponent(run.id)}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? `Could not ${action} the run.`);
        return;
      }
      if (json.data?.run) setRun(json.data.run as HarnessRunView);
      setNotice(action === "cancel" ? "Cancellation requested." : action === "pause" ? "Pause requested at the next safe turn boundary." : "Resumed.");
      if (action === "resume") trackRun(run.id);
    } catch {
      setError(`Network error while trying to ${action} the run.`);
    } finally {
      setBusy(null);
    }
  }

  async function decide(decision: "approved" | "rejected") {
    if (!run?.pendingApproval || busy) return;
    setBusy(decision);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/harness/runs/${encodeURIComponent(run.id)}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toolCallId: run.pendingApproval.toolCallId, decision, reason: decision === "rejected" ? "Rejected in Studio" : "Approved in Studio" }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not record the approval decision.");
        return;
      }
      if (json.data?.run) setRun(json.data.run as HarnessRunView);
      setNotice(decision === "approved" ? "Approved; execution continuing." : "Rejected; the agent will adapt.");
      if (decision === "approved") trackRun(run.id);
      else await refreshRun(run.id);
    } catch {
      setError("Network error while submitting the approval decision.");
    } finally {
      setBusy(null);
    }
  }

  const events = run ? [...run.events].sort((a, b) => a.sequence - b.sequence).slice(-18) : [];
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ display: "grid", gap: 6 }}>
        <textarea
          className="input"
          rows={3}
          style={{ fontSize: 12, resize: "vertical" }}
          placeholder="Describe an engineering task for the autonomous harness…"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          maxLength={8000}
          aria-label="Autonomous harness prompt"
        />
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <select className="select" style={{ height: 28, fontSize: 11, flex: 1 }} value={mode} onChange={(event) => setMode(event.target.value as typeof mode)} aria-label="Harness permission mode">
            <option value="plan">Plan / read only</option>
            <option value="workspace_auto">Workspace auto</option>
            <option value="advanced">Advanced workspace</option>
          </select>
          <select className="select" style={{ height: 28, fontSize: 11 }} value={engine} onChange={(event) => setEngine(event.target.value as typeof engine)} aria-label="Harness model adapter">
            <option value="builtin">Built-in engine</option>
            <option value="configured">Configured provider</option>
          </select>
          <button type="button" className="btn btn-primary btn-sm" style={{ height: 28, padding: "0 10px", fontSize: 11.5 }} onClick={() => void startRun()} disabled={busy !== null || prompt.trim().length < 2}>
            {busy === "start" ? <Loader2 size={12} className="spin" /> : <Send size={12} />} Start harness
          </button>
        </div>
        <span className="faint" style={{ fontSize: 10.5 }}>The harness executes real workspace tools, streams persisted events, pauses for destructive approvals, and verifies before reporting completion.</span>
      </div>

      {error && <div className="studio-banner error" role="alert"><AlertTriangle size={13} /><span>{error}</span></div>}
      {notice && <div className="studio-banner" role="status"><CheckCircle2 size={13} /><span>{notice}</span></div>}

      {!run ? (
        <p className="faint" style={{ fontSize: 12 }}>No active harness run. Start one above or open a recent run below.</p>
      ) : (
        <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 10, display: "grid", gap: 8 }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <span className={`badge ${stateBadgeClass(run.state)}`}>{run.state.replace(/_/g, " ").toLowerCase()}</span>
            <span className="badge">{run.permissionMode}</span>
            <span className="faint" style={{ fontSize: 10.5 }}>
              {run.turnCount} turn(s) · {run.toolCallCount} tool call(s) · {run.tokenInput + run.tokenOutput} tok
            </span>
            <div style={{ flex: 1 }} />
            {!run.terminal && run.state !== "AWAITING_APPROVAL" && (
              <>
                {run.state === "PAUSED" ? (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ height: 25, padding: "0 8px", fontSize: 10.5 }} onClick={() => void control("resume")} disabled={busy !== null}>
                    {busy === "resume" ? <Loader2 size={11} className="spin" /> : <Play size={11} />} Resume
                  </button>
                ) : (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ height: 25, padding: "0 8px", fontSize: 10.5 }} onClick={() => void control("pause")} disabled={busy !== null}>
                    {busy === "pause" ? <Loader2 size={11} className="spin" /> : <Pause size={11} />} Pause
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" style={{ height: 25, padding: "0 8px", fontSize: 10.5 }} onClick={() => void control("cancel")} disabled={busy !== null}>
                  {busy === "cancel" ? <Loader2 size={11} className="spin" /> : <Square size={11} />} Cancel
                </button>
              </>
            )}
          </div>

          {run.pendingApproval && (
            <div className="studio-banner warn" role="alert" style={{ marginTop: 0 }}>
              <ShieldAlert size={14} />
              <div style={{ flex: 1 }}>
                <strong>Approval required: {run.pendingApproval.toolId}</strong>
                <div style={{ fontSize: 10.5, marginTop: 2 }}>{run.pendingApproval.reason}</div>
                <pre style={{ margin: "4px 0 0", fontSize: 10, whiteSpace: "pre-wrap", maxHeight: 90, overflow: "auto" }}>{JSON.stringify(run.pendingApproval.argsSummary)}</pre>
              </div>
              <button type="button" className="btn btn-primary btn-sm" style={{ height: 26, padding: "0 8px", fontSize: 11 }} onClick={() => void decide("approved")} disabled={busy !== null}>Approve</button>
              <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 8px", fontSize: 11 }} onClick={() => void decide("rejected")} disabled={busy !== null}>Reject</button>
            </div>
          )}

          {(run.summary || run.error) && (
            <div style={{ fontSize: 11.5, color: run.error ? "#ffb4b4" : "inherit" }}>
              {run.error ?? run.summary}
            </div>
          )}

          {run.requirements.length > 0 && (
            <div style={{ display: "grid", gap: 4 }}>
              <strong style={{ fontSize: 11.5 }}>Requirement ledger</strong>
              {run.requirements.slice(0, 12).map((requirement, index) => (
                <div key={`${requirement.index ?? index}-${requirement.description.slice(0, 40)}`} style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 11 }}>
                  <span className={`badge ${requirement.passed ? "success" : requirement.status === "failed" ? "danger" : "warn"}`} style={{ flex: "0 0 auto" }}>
                    {requirement.passed ? <CheckCircle2 size={10} /> : requirement.status === "failed" ? <XCircle size={10} /> : <Clock size={10} />} {requirement.status ?? "pending"}
                  </span>
                  <span style={{ flex: 1 }}>{requirement.description}</span>
                </div>
              ))}
            </div>
          )}

          {run.toolCalls.length > 0 && (
            <details open={run.toolCalls.length <= 8}>
              <summary style={{ cursor: "pointer", fontSize: 11.5 }}>Tool activity ({run.toolCalls.length})</summary>
              <div style={{ display: "grid", gap: 4, marginTop: 6, maxHeight: 220, overflow: "auto" }}>
                {run.toolCalls.slice(-30).map((call) => (
                  <div key={call.toolCallId} style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 10.5, padding: "4px 6px", borderRadius: 6, background: "rgba(255,255,255,.03)" }}>
                    <span className={`badge ${call.status === "completed" ? "success" : call.status === "failed" || call.status === "denied" ? "danger" : call.status === "awaiting_approval" ? "warn" : ""}`} style={{ flex: "0 0 auto" }}>{call.status}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="mono" style={{ color: "#cfd8ff" }}>{call.toolId}</div>
                      <div className="faint" style={{ overflowWrap: "anywhere" }}>{call.resultSummary ?? call.errorCode ?? call.risk}</div>
                    </div>
                    {call.durationMs !== null && <span className="faint" style={{ flex: "0 0 auto" }}>{call.durationMs}ms</span>}
                  </div>
                ))}
              </div>
            </details>
          )}

          {run.changedPaths.length > 0 && (
            <div style={{ fontSize: 11 }}>
              <strong>Changed files:</strong> <span className="mono">{run.changedPaths.join(", ")}</span>
            </div>
          )}

          {events.length > 0 && (
            <details>
              <summary style={{ cursor: "pointer", fontSize: 11.5 }}>Execution stream ({run.events.length} events)</summary>
              <div style={{ display: "grid", gap: 3, marginTop: 6, maxHeight: 180, overflow: "auto" }}>
                {events.map((event) => (
                  <div key={`${event.sequence}-${event.type}`} className="faint mono" style={{ fontSize: 10 }}>
                    #{event.sequence} {event.type} {event.payload.toolId ? `· ${String(event.payload.toolId)}` : ""}{event.payload.state ? `· ${String(event.payload.state)}` : ""}
                  </div>
                ))}
              </div>
            </details>
          )}

          {run.terminal && (
            <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 8px", fontSize: 10.5, justifySelf: "start" }} onClick={() => void startRun(run.prompt)} disabled={busy !== null}>
              <RotateCw size={11} /> Retry as new run
            </button>
          )}
        </div>
      )}

      {runs.length > 0 && (
        <div style={{ display: "grid", gap: 4 }}>
          <strong style={{ fontSize: 11.5 }}>Recent harness runs</strong>
          {runs.slice(0, 6).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setRun(item);
                if (!item.terminal && item.state !== "AWAITING_APPROVAL") trackRun(item.id);
              }}
              style={{ textAlign: "left", background: "rgba(255,255,255,.03)", border: "1px solid var(--border)", borderRadius: 7, padding: "5px 7px", cursor: "pointer", color: "inherit", fontSize: 10.5, display: "flex", gap: 6, alignItems: "center" }}
            >
              <span className={`badge ${stateBadgeClass(item.state)}`}>{item.state.replace(/_/g, " ").toLowerCase()}</span>
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.prompt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
