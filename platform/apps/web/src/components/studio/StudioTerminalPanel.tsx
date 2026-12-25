"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Terminal } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface TerminalRequestRow {
  id: string;
  requestId: string;
  operationCategory: string;
  executable: string;
  args: string[];
  status: string;
  resultSummary?: string | null;
  errorCode?: string | null;
  exitCode?: number | null;
  durationMs?: number | null;
  createdAt?: string | null;
}

const PROFILES = ["frontend_development", "unit_testing", "build_validation", "database_testing", "backend_development", "security_scanning", "dependency_management", "local_preview"];
const OPERATIONS = ["install", "build", "test", "lint", "typecheck", "run_tests", "migration_dry_run", "schema_validate", "audit", "update", "dev_server"];

/**
 * Structured terminal request UI. Only status transitions and sanitized summaries are shown;
 * raw terminal output is stored internally, redacted and never returned to ordinary users.
 */
export function StudioTerminalPanel({ sessionId, workspaceId, projectId, enabled }: { sessionId: string; workspaceId: string | null; projectId: string; enabled: boolean }) {
  const [requests, setRequests] = useState<TerminalRequestRow[]>([]);
  const [executable, setExecutable] = useState("npm");
  const [args, setArgs] = useState("test");
  const [operationCategory, setOperationCategory] = useState("test");
  const [policyProfile, setPolicyProfile] = useState("unit_testing");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await apiRequest<{ requests: TerminalRequestRow[] }>(`/api/editor/terminal?editorSessionId=${encodeURIComponent(sessionId)}`).catch(() => null);
    if (result?.ok && result.data?.requests) setRequests(result.data.requests);
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!workspaceId) { setError("Workspace is not active yet."); return; }
    setBusy(true);
    setError(null);
    setNotice(null);
    const parsedArgs = args.split(" ").map((value) => value.trim()).filter(Boolean);
    const result = await apiRequest<{ request: TerminalRequestRow }>("/api/editor/terminal/request", {
      method: "POST",
      body: { editorSessionId: sessionId, workspaceId, projectId, operationCategory, executable: executable.trim(), args: parsedArgs, cwd: "/workspace", envProfile: "sandbox", policyProfile },
    });
    if (!result.ok) setError(result.error ?? "Terminal request was rejected by policy or runtime.");
    else {
      setNotice(result.data?.request.resultSummary ?? "Terminal request processed. No raw output is returned.");
      setRequests((prev) => [result.data!.request, ...prev]);
    }
    setBusy(false);
    await load();
  }

  async function cancel(requestId: string) {
    setBusy(true);
    const result = await apiRequest(`/api/editor/terminal/${requestId}/cancel`, { method: "POST" });
    if (!result.ok) setError(result.error ?? "Could not cancel the terminal request.");
    setBusy(false);
    await load();
  }

  async function approve(requestId: string) {
    const reason = window.prompt("Reason for approving this terminal command (recorded)");
    if (!reason || reason.trim().length < 4) return;
    setBusy(true);
    const result = await apiRequest(`/api/editor/terminal/${requestId}/approve`, { method: "POST", body: { reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not approve the terminal request.");
    setBusy(false);
    await load();
  }

  if (!enabled) return null;

  return (
    <div className="glass-card" style={{ display: "grid", gap: 10 }}>
      <h3 style={{ margin: 0 }}><Terminal size={15} style={{ verticalAlign: "-2px" }} /> Agent terminal</h3>
      <p className="faint" style={{ fontSize: 11.5, margin: 0 }}>Structured requests only (executable + argument array, never shell strings). Commands execute in an isolated sandbox runtime with allowlisted profiles and default-deny egress. Raw output is never displayed.</p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <form onSubmit={submit} style={{ display: "grid", gap: 8 }}>
        <div className="form-row">
          <div className="field"><label htmlFor="st-exec">Executable</label><input id="st-exec" className="input mono" value={executable} onChange={(event) => setExecutable(event.target.value)} placeholder="pnpm" /></div>
          <div className="field" style={{ flex: 1 }}><label htmlFor="st-args">Arguments (space separated)</label><input id="st-args" className="input mono" value={args} onChange={(event) => setArgs(event.target.value)} placeholder="test" /></div>
        </div>
        <div className="form-row">
          <div className="field"><label htmlFor="st-op">Operation</label><select id="st-op" className="select" value={operationCategory} onChange={(event) => setOperationCategory(event.target.value)}>{OPERATIONS.map((op) => <option key={op} value={op}>{op}</option>)}</select></div>
          <div className="field"><label htmlFor="st-prof">Policy profile</label><select id="st-prof" className="select" value={policyProfile} onChange={(event) => setPolicyProfile(event.target.value)}>{PROFILES.map((profile) => <option key={profile} value={profile}>{profile}</option>)}</select></div>
        </div>
        <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy || !executable.trim()}>{busy ? <Loader2 size={13} className="spin" /> : null} Request command</button></div>
      </form>
      {requests.length > 0 && (
        <div style={{ display: "grid", gap: 6 }}>
          {requests.slice(0, 6).map((request) => (
            <div key={request.id} className="list-row" style={{ padding: "6px 0" }}>
              <div>
                <div className="primary mono" style={{ fontSize: 12 }}>{request.executable} {request.args.join(" ")}</div>
                <div className="secondary" style={{ fontSize: 11 }}>{text(request.resultSummary, request.status)} {request.errorCode ? `(${request.errorCode})` : ""}</div>
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <span className={`badge ${request.status === "succeeded" ? "success" : request.status === "denied" || request.status === "failed" ? "danger" : "warn"}`}>{request.status}</span>
                {request.status === "awaiting_approval" && <button type="button" className="btn btn-primary btn-sm" onClick={() => void approve(request.id)}>Approve</button>}
                {["queued", "running", "awaiting_approval"].includes(request.status) && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void cancel(request.id)}>Cancel</button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
