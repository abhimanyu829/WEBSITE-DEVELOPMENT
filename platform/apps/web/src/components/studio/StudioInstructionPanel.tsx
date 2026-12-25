"use client";

import { useState } from "react";
import { Check, Loader2, Play, RotateCcw, Send, X } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface TaskStep {
  stepKey?: unknown;
  stepNumber?: unknown;
  status?: unknown;
}

interface TaskView {
  id: string;
  prompt?: string;
  state: string;
  executionStatus: string;
  summary?: string | null;
  refusal?: boolean;
  error?: string | null;
  approvalLevel?: number;
  steps?: TaskStep[];
  changeset?: { id: string; changesetStatus: string; validationStatus: string; approvalLevel: number; changedFileCount: number; validationSteps?: Array<{ step: string; status: string }> } | null;
}

const EXAMPLE_PROMPTS = [
  "Add a contact form to the home page",
  "Add a REST endpoint at /api/health that returns { status: 'ok' }",
  "Add a users table with email and created_at",
  "Add email/password authentication with a login page",
];

export function StudioInstructionPanel({ sessionId, initialTasks, enabled }: { sessionId: string; initialTasks: TaskView[]; enabled: boolean }) {
  const [tasks, setTasks] = useState<TaskView[]>(initialTasks);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [polling, setPolling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function pollTask(id: string): Promise<void> {
    setPolling(id);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await apiRequest<{ task: TaskView }>(`/api/editor/agent/tasks/${id}`);
      if (!response.ok || !response.data?.task) break;
      const task = response.data.task;
      setTasks((prev) => [task, ...prev.filter((item) => item.id !== task.id)]);
      if (!["queued", "running"].includes(task.executionStatus)) break;
      await new Promise((resolve) => window.setTimeout(resolve, 700));
    }
    setPolling(null);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (prompt.trim().length < 2) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ task: TaskView }>("/api/editor/agent/tasks", { method: "POST", body: { sessionId, prompt: prompt.trim() } });
    if (!result.ok || !result.data?.task) {
      setError(result.error ?? "Could not start the agent task.");
      setBusy(false);
      return;
    }
    const task = result.data.task;
    setTasks((prev) => [task, ...prev]);
    setPrompt("");
    setBusy(false);
    await pollTask(task.id);
  }

  async function approve(taskId: string) {
    setBusy(true);
    setError(null);
    const result = await apiRequest<{ task: TaskView }>(`/api/editor/agent/tasks/${taskId}/approve`, { method: "POST", body: { note: "Approved in Studio" } });
    if (!result.ok) setError(result.error ?? "Could not approve the task.");
    else {
      if (result.data?.task) setTasks((prev) => [result.data!.task, ...prev.filter((item) => item.id !== taskId)]);
      setNotice("Changes approved and committed.");
    }
    setBusy(false);
  }

  async function reject(taskId: string) {
    const note = window.prompt("Reason for rejecting these changes");
    if (!note || note.trim().length < 2) return;
    setBusy(true);
    setError(null);
    const result = await apiRequest<{ task: TaskView }>(`/api/editor/agent/tasks/${taskId}/reject`, { method: "POST", body: { note: note.trim() } });
    if (!result.ok) setError(result.error ?? "Could not reject the task.");
    else {
      if (result.data?.task) setTasks((prev) => [result.data!.task, ...prev.filter((item) => item.id !== taskId)]);
      setNotice("Changes rejected. The previous revision remains intact.");
    }
    setBusy(false);
  }

  async function cancel(taskId: string) {
    setBusy(true);
    const result = await apiRequest<{ task: TaskView }>(`/api/editor/agent/tasks/${taskId}/cancel`, { method: "POST" });
    if (result.data?.task) setTasks((prev) => [result.data!.task, ...prev.filter((item) => item.id !== taskId)]);
    setBusy(false);
  }

  if (!enabled) {
    return (
      <div className="glass-card">
        <h3>AI agent</h3>
        <p className="muted">The AI agent is restricted on your current plan. Upgrade to unlock multi-step development tasks.</p>
      </div>
    );
  }

  const activeTask = tasks.find((task) => ["QUEUED", "PLANNING", "CONTEXT_LOADING", "IMPLEMENTING", "VALIDATING", "TESTING"].includes(task.state));

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div className="glass-card">
        <h3>Describe your change</h3>
        <form onSubmit={submit} style={{ display: "grid", gap: 10, marginTop: 10 }}>
          <textarea
            className="textarea"
            rows={4}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Describe what to build or change. The agent plans, edits in an isolated changeset, validates and reports a summary."
            maxLength={8000}
            aria-label="Agent instruction"
          />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
            <span className="faint" style={{ fontSize: 11.5 }}>No raw source or terminal output is returned. Sensitive changes require approval.</span>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || prompt.trim().length < 2}>
              {busy ? <Loader2 size={14} className="spin" /> : <Send size={14} />} Send to agent
            </button>
          </div>
        </form>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
          {EXAMPLE_PROMPTS.map((example) => (
            <button key={example} type="button" className="btn btn-ghost btn-sm" onClick={() => setPrompt(example)} style={{ fontSize: 11.5 }}>{example}</button>
          ))}
        </div>
        {error && <div className="alert error" style={{ marginTop: 10 }}>{error}</div>}
        {notice && <div className="alert success" style={{ marginTop: 10 }}>{notice}</div>}
      </div>

      {activeTask && (
        <div className="glass-card">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Loader2 size={14} className="spin" />
            <strong style={{ fontSize: 13 }}>Agent working: {activeTask.state}</strong>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void cancel(activeTask.id)}><X size={12} /> Cancel</button>
          </div>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 10 }}>
            {(activeTask.steps ?? []).slice(-8).map((step, index) => (
              <span key={index} className={`badge ${step.status === "completed" ? "success" : step.status === "failed" ? "danger" : step.status === "started" ? "info" : ""}`} style={{ fontSize: 10.5 }}>{text(step.stepKey, "step")}</span>
            ))}
          </div>
        </div>
      )}

      <div className="glass-card">
        <h3>Task history</h3>
        {tasks.length === 0 ? (
          <p className="muted">No agent tasks yet.</p>
        ) : (
          <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
            {tasks.slice(0, 12).map((task) => (
              <div key={task.id} className="quick-tile" style={{ cursor: "default", display: "grid", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 12.5 }}>{text(task.prompt, "Agent task").slice(0, 90)}</strong>
                  <span className={`badge ${["COMPLETED"].includes(task.state) ? "success" : ["FAILED", "BLOCKED", "CANCELLED"].includes(task.state) ? "danger" : task.state === "AWAITING_APPROVAL" ? "warn" : "info"}`}>{task.state}</span>
                </div>
                {task.summary && <p style={{ margin: 0, fontSize: 12.5 }} className={task.refusal ? "muted" : ""}>{task.summary}</p>}
                {task.error && <p style={{ margin: 0, fontSize: 11.5, color: "var(--danger)" }}>{task.error}</p>}
                {task.steps && task.steps.length > 0 && (
                  <details>
                    <summary className="faint" style={{ fontSize: 11.5, cursor: "pointer" }}>Execution steps ({task.steps.length})</summary>
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 6 }}>
                      {task.steps.map((step, index) => (
                        <span key={index} className={`badge ${step.status === "completed" ? "success" : step.status === "failed" ? "danger" : ""}`} style={{ fontSize: 10.5 }}>{text(step.stepKey)}: {text(step.status)}</span>
                      ))}
                    </div>
                  </details>
                )}
                {task.changeset && (
                  <div style={{ fontSize: 11.5 }} className="faint">
                    Changeset: {task.changeset.changedFileCount} file(s) - validation {task.changeset.validationStatus} - status {task.changeset.changesetStatus}
                    {task.changeset.validationSteps && task.changeset.validationSteps.length > 0 && (
                      <span> ({task.changeset.validationSteps.filter((step) => step.status === "passed").length} checks passed)</span>
                    )}
                  </div>
                )}
                {task.state === "AWAITING_APPROVAL" && task.approvalLevel !== undefined && task.approvalLevel >= 3 && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void approve(task.id)}><Check size={13} /> {task.approvalLevel >= 4 ? "Approve (requires admin)" : "Approve and commit"}</button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void reject(task.id)}><X size={13} /> Reject</button>
                    {task.approvalLevel >= 4 && <span className="badge warn">Pending platform approval: review in Approvals or security changesets</span>}
                  </div>
                )}
                {task.state === "FAILED" && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setPrompt(task.prompt ?? "") }><RotateCcw size={12} /> Retry</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
