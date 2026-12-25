"use client";

import { useEffect, useState } from "react";
import { Activity, Loader2 } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface SessionStatus {
  status: string;
  agentStatus: string;
  workspaceStatus: string | null;
  riskScore: number;
  permissions: number;
  modelConfigId: string | null;
}

interface TaskRow {
  id: string;
  state: string;
  taskType: string;
  summary?: string | null;
  approvalLevel?: number;
}

export function StudioOperationsPanel({ projectId, sessionId, featureFlags }: { projectId: string; sessionId: string; featureFlags: { aiAgent: boolean; preview: boolean; terminal: boolean; connectors: boolean; skills: boolean; mcp: boolean; deploy: boolean } }) {
  const [session, setSession] = useState<SessionStatus | null>(null);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [pendingChanges, setPendingChanges] = useState(0);
  const [previewState, setPreviewState] = useState("on_demand");
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    const [statusResult, taskResult, changeResult, previewResult] = await Promise.all([
      apiRequest<{ session: SessionStatus }>(`/api/editor/sessions/${sessionId}/status`),
      apiRequest<{ tasks: TaskRow[] }>(`/api/editor/agent/tasks?sessionId=${encodeURIComponent(sessionId)}`),
      apiRequest<{ changesets: Array<{ changesetStatus: string }> }>(`/api/editor/changesets?projectId=${encodeURIComponent(projectId)}`),
      apiRequest<{ sessions: Array<{ browserState: string }> }>(`/api/editor/preview/sessions?editorSessionId=${encodeURIComponent(sessionId)}`),
    ]);
    if (statusResult.data?.session) setSession(statusResult.data.session);
    if (taskResult.data?.tasks) setTasks(taskResult.data.tasks);
    if (changeResult.data?.changesets) setPendingChanges(changeResult.data.changesets.filter((c) => ["draft", "validated", "ready_for_approval", "awaiting_admin_approval"].includes(c.changesetStatus)).length);
    if (previewResult.ok) {
      const active = previewResult.data?.sessions?.find((p) => ["starting", "running", "idle"].includes(p.browserState));
      setPreviewState(active ? active.browserState : "on_demand");
    } else setPreviewState("not_configured");
    setBusy(false);
  }

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 6000);
    return () => window.clearInterval(timer);
  }, [sessionId, projectId]);

  const activeTask = tasks.find((task) => ["QUEUED", "PLANNING", "CONTEXT_LOADING", "IMPLEMENTING", "VALIDATING", "TESTING"].includes(task.state));
  const approvalTask = tasks.find((task) => task.state === "AWAITING_APPROVAL");
  const latestTask = activeTask ?? approvalTask ?? tasks[0] ?? null;

  return (
    <div className="glass-card" style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ margin: 0 }}><Activity size={15} style={{ verticalAlign: "-2px" }} /> Project operations</h3>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()} disabled={busy}>{busy ? <Loader2 size={12} className="spin" /> : null} Refresh</button>
      </div>
      <dl className="kv" style={{ margin: 0, fontSize: 12 }}>
        <dt>Session</dt><dd>{session ? session.status : "-"}</dd>
        <dt>Workspace</dt><dd>{session?.workspaceStatus ?? "-"}</dd>
        <dt>Agent</dt><dd>{activeTask ? `${activeTask.state} (${activeTask.taskType})` : session?.agentStatus ?? "idle"}</dd>
        <dt>Latest task</dt><dd>{latestTask ? `${latestTask.state}` : "No tasks yet"}</dd>
        <dt>Tests / validation</dt><dd>{latestTask ? `${latestTask.state === "COMPLETED" ? "passed" : latestTask.state === "FAILED" ? "failed or not run" : "pending"}` : "No validation run"}</dd>
        <dt>Build</dt><dd>{latestTask?.state === "COMPLETED" ? "verified" : latestTask?.state === "FAILED" ? "failed" : "not run"}</dd>
        <dt>Preview</dt><dd>{previewState}</dd>
        <dt>Pending changes</dt><dd>{pendingChanges}</dd>
        <dt>Pending approvals</dt><dd>{approvalTask ? `${approvalTask.approvalLevel && approvalTask.approvalLevel >= 4 ? "admin approval" : "user approval"}` : "none"}</dd>
        <dt>Security</dt><dd>{session && session.riskScore >= 60 ? "restricted - investigate" : "normal"}</dd>
        <dt>Deployment readiness</dt><dd>{featureFlags.deploy ? (latestTask?.state === "COMPLETED" ? "ready to deploy" : "pending changes") : "restricted"}</dd>
      </dl>
      <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 4 }}>
        <span className={`badge ${featureFlags.aiAgent ? "success" : ""}`}>AI agent {featureFlags.aiAgent ? "on" : "restricted"}</span>
        <span className={`badge ${featureFlags.preview ? "success" : ""}`}>Preview {featureFlags.preview ? "on" : "restricted"}</span>
        <span className={`badge ${featureFlags.terminal ? "success" : ""}`}>Terminal {featureFlags.terminal ? "on" : "restricted"}</span>
        <span className={`badge ${featureFlags.connectors ? "success" : ""}`}>Connectors {featureFlags.connectors ? "on" : "restricted"}</span>
        <span className={`badge ${featureFlags.skills ? "success" : ""}`}>Skills {featureFlags.skills ? "on" : "restricted"}</span>
        <span className={`badge ${featureFlags.mcp ? "success" : ""}`}>MCP {featureFlags.mcp ? "on" : "restricted"}</span>
      </div>
      <p className="faint" style={{ fontSize: 11, margin: 0 }}>Raw source files and raw terminal output are never displayed for ordinary users. {text(session?.modelConfigId, "")}</p>
    </div>
  );
}
