"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export interface LiveSessionRow {
  sessionId: string;
  orgId: string;
  userId: string;
  userEmail: string | null;
  accountStatus: string;
  projectId: string;
  projectName: string | null;
  workspaceId: string | null;
  workspaceStatus: string | null;
  agentStatus: string;
  status: string;
  startedAt: string | null;
  riskScore: number;
  securityStatus: string;
  lastSecurityEvent: string | null;
  terminalStatus: string;
  previewStatus: string;
}

export function AdminLiveSessions({ sessions }: { sessions: LiveSessionRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(session: LiveSessionRow, action: "terminate" | "force-logout" | "isolate") {
    const label = action === "terminate" ? "TERMINATE AI AGENT" : action === "force-logout" ? "FORCE LOGOUT SESSION" : "ISOLATE WORKSPACE";
    const reason = window.prompt(`${label} for session ${session.sessionId.slice(0, 8)}. Record reason (audited)`);
    if (!reason || reason.trim().length < 4) return;
    if (!window.confirm(`${label}? This is an emergency intervention and will be tracked per subsystem.`)) return;
    setBusy(`${action}:${session.sessionId}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ result: { complete: boolean; durationMs: number; failedSubsystems: string[] }; incidentId: string | null }>(`/api/admin/security/sessions/${session.sessionId}/${action}`, { method: "POST", body: { reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Emergency action failed.");
    else setNotice(`${label}: ${result.data?.result.complete ? "all subsystems confirmed" : `incomplete (${result.data?.result.failedSubsystems.join(", ")})`} in ${result.data?.result.durationMs ?? "?"} ms.`);
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1180 }}>
            <thead><tr><th>Session</th><th>User</th><th>Project</th><th>Status</th><th>Agent</th><th>Workspace</th><th>Terminal</th><th>Preview</th><th>Risk</th><th>Actions</th></tr></thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.sessionId}>
                  <td><Link href={`/admin/security/live-sessions/${session.sessionId}?orgId=${encodeURIComponent(session.orgId)}`} className="mono" style={{ fontSize: 11.5, textDecoration: "underline" }}>{session.sessionId.slice(0, 10)}...</Link><div className="cell-sub">{session.startedAt ? String(session.startedAt).slice(0, 19).replace("T", " ") : "-"}</div></td>
                  <td><div className="cell-main">{session.userEmail ?? session.userId.slice(0, 10)}</div><div className="cell-sub">{session.accountStatus}</div></td>
                  <td>{session.projectName ?? session.projectId.slice(0, 8)}</td>
                  <td><span className={`badge ${session.status === "ACTIVE" ? "success" : session.status === "TERMINATED" ? "danger" : "warn"}`}>{session.status}</span></td>
                  <td>{session.agentStatus}</td>
                  <td>{session.workspaceStatus ?? "-"}</td>
                  <td>{session.terminalStatus}</td>
                  <td>{session.previewStatus}</td>
                  <td><span className={`badge ${session.riskScore >= 85 ? "danger" : session.riskScore >= 60 ? "warn" : ""}`}>{session.riskScore}</span></td>
                  <td>
                    {session.status !== "TERMINATED" ? (
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-danger btn-sm" disabled={busy !== null} onClick={() => void act(session, "terminate")}>{busy === `terminate:${session.sessionId}` ? <Loader2 size={12} className="spin" /> : null} Terminate</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(session, "force-logout")}>Force logout</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(session, "isolate")}>Isolate workspace</button>
                      </div>
                    ) : <span className="badge">ended</span>}
                  </td>
                </tr>
              ))}
              {sessions.length === 0 && <tr><td colSpan={10} className="muted">No editor sessions yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function AdminIncidentActions({ incidentId, status, orgId }: { incidentId: string; status: string; orgId: string }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [resolution, setResolution] = useState("");
  const [assignedAdminId, setAssignedAdminId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(action: string) {
    if (reason.trim().length < 2) { setError("Enter a reason/note first."); return; }
    setBusy(action);
    setError(null);
    setNotice(null);
    const result = await apiRequest(`/api/admin/security/incidents/${incidentId}`, {
      method: "PATCH",
      body: { action, reason: reason.trim(), orgId, ...(assignedAdminId.trim() ? { assignedAdminId: assignedAdminId.trim() } : {}), ...(resolution.trim() ? { resolution: resolution.trim() } : {}) },
    });
    if (!result.ok) setError(result.error ?? "Incident update failed.");
    else { setNotice(`Incident ${action} recorded.`); setReason(""); setResolution(""); router.refresh(); }
    setBusy(null);
  }

  const actions: Array<[string, string]> = [
    ["acknowledge", "Acknowledge"],
    ["investigate", "Investigate"],
    ["assign", "Assign to admin"],
    ["contain", "Mark contained"],
    ["resolve", "Resolve"],
    ["false_positive", "False positive"],
    ["reopen", "Reopen"],
  ];

  return (
    <div className="glass-card" style={{ display: "grid", gap: 10 }}>
      <h3 style={{ margin: 0 }}>Incident actions (current: {status})</h3>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="form-row">
        <div className="field" style={{ flex: 1 }}><label htmlFor="inc-reason">Reason / note (audited)</label><input id="inc-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
        <div className="field"><label htmlFor="inc-admin">Assign admin user id (optional)</label><input id="inc-admin" className="input mono" value={assignedAdminId} onChange={(event) => setAssignedAdminId(event.target.value)} /></div>
      </div>
      <div className="field"><label htmlFor="inc-resolution">Resolution summary (for resolve / false positive)</label><input id="inc-resolution" className="input" value={resolution} onChange={(event) => setResolution(event.target.value)} /></div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {actions.map(([action, label]) => (
          <button key={action} type="button" className={`btn btn-sm ${action === "contain" || action === "resolve" ? "btn-primary" : "btn-ghost"}`} disabled={busy !== null} onClick={() => void act(action)}>
            {busy === action ? <Loader2 size={12} className="spin" /> : null} {label}
          </button>
        ))}
      </div>
      <p className="faint" style={{ fontSize: 11, margin: 0 }}>To terminate an active session or suspend an account, open the affected live session or use Live sessions / global controls. Every action is written to admin security interventions and audit logs.</p>
    </div>
  );
}

export function AdminIncidentContainment({ orgId, sessionId, userId, projectId }: { orgId: string; sessionId: string | null; userId: string | null; projectId: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(kind: "terminate" | "isolate" | "suspend" | "force-logout") {
    const reason = window.prompt(`Record a reason for ${kind.replace("-", " ")} (audited emergency intervention)`);
    if (!reason || reason.trim().length < 4) return;
    if (!window.confirm(`Confirm ${kind.replace("-", " ")} for the affected target?`)) return;
    setBusy(kind);
    setError(null);
    setNotice(null);
    let result: { ok: boolean; error?: string | null; data?: { result?: { complete: boolean; durationMs: number } } | null };
    if (kind === "terminate" && sessionId) result = await apiRequest(`/api/admin/security/sessions/${sessionId}/terminate`, { method: "POST", body: { reason: reason.trim() } });
    else if (kind === "force-logout" && sessionId) result = await apiRequest(`/api/admin/security/sessions/${sessionId}/force-logout`, { method: "POST", body: { reason: reason.trim() } });
    else if (kind === "isolate") result = await apiRequest(`/api/admin/security/sessions/${sessionId ?? "workspace"}/isolate`, { method: "POST", body: { reason: reason.trim(), ...(sessionId ? {} : { orgId }) } });
    else if (kind === "suspend" && userId) result = await apiRequest(`/api/admin/security/users/${userId}/suspend`, { method: "POST", body: { reason: reason.trim(), orgId } });
    else { setError("No target available for this action."); setBusy(null); return; }
    if (!result.ok) setError(result.error ?? "Emergency action failed.");
    else setNotice(`${kind.replace("-", " ")} executed${result.data?.result ? ` (${result.data.result.complete ? "all subsystems confirmed" : "incomplete propagation"}; ${result.data.result.durationMs} ms)` : ""}.`);
    setBusy(null);
    router.refresh();
  }

  return (
    <div className="glass-card" style={{ display: "grid", gap: 8, borderColor: "rgba(239,68,68,.45)" }}>
      <h3 style={{ margin: 0 }}>Containment controls</h3>
      <p className="faint" style={{ fontSize: 12, margin: 0 }}>Direct emergency actions for the affected session, user or workspace. Every action requires a reason, is audited and propagates per subsystem.</p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {sessionId && <button type="button" className="btn btn-danger btn-sm" disabled={busy !== null} onClick={() => void act("terminate")}>{busy === "terminate" ? <Loader2 size={12} className="spin" /> : null} Terminate AI agent</button>}
        {sessionId && <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act("force-logout")}>Force logout session</button>}
        {sessionId && <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act("isolate")}>Isolate workspace</button>}
        {userId && <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act("suspend")}>Suspend account</button>}
      </div>
      {projectId && <span className="faint mono" style={{ fontSize: 11 }}>Affected project {projectId}</span>}
    </div>
  );
}

export function AdminAlertsPanel({ deliveries, recipients, providerConfigured }: { deliveries: Array<Record<string, unknown>>; recipients: Array<Record<string, unknown>>; providerConfigured: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("primary");
  const [reason, setReason] = useState("");

  async function deliver() {
    setBusy("deliver");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ processed: number; sent: number; failed: number; providerConfigured: boolean }>("/api/admin/security/alerts", { method: "POST", body: { action: "deliver", limit: 25 } });
    if (!result.ok) setError(result.error ?? "Alert delivery failed.");
    else if (!result.data?.providerConfigured) setError("Alert delivery provider is not configured. Queued alerts remain stored; add SECURITY_ALERT_WEBHOOK_URL and SECURITY_ALERT_WEBHOOK_TOKEN.");
    else setNotice(`Processed ${result.data.processed}, sent ${result.data.sent}, failed ${result.data.failed}.`);
    setBusy(null);
    router.refresh();
  }

  async function addRecipient(event: React.FormEvent) {
    event.preventDefault();
    setBusy("recipient");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/security/alerts", { method: "POST", body: { action: "upsert_recipient", email, role, active: true, reason } });
    if (!result.ok) setError(result.error ?? "Could not save recipient.");
    else { setNotice("Alert recipient saved."); setEmail(""); setReason(""); router.refresh(); }
    setBusy(null);
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {!providerConfigured && <div className="alert info">Alert email provider is not configured. Incidents remain stored in the outbox and can be delivered when SECURITY_ALERT_WEBHOOK_URL and SECURITY_ALERT_WEBHOOK_TOKEN are configured.</div>}
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="glass-card">
        <h3>Red alert delivery outbox</h3>
        <p>Subject: <code className="mono">CRITICAL SECURITY ALERT — AI DEVELOPMENT RUNTIME</code>. Alerts never include secrets, raw source or credential material. Duplicate incidents to the same recipient are suppressed.</p>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void deliver()}>{busy === "deliver" ? <Loader2 size={13} className="spin" /> : null} Deliver queued alerts</button>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Created</th><th>Recipient</th><th>Subject</th><th>Status</th><th>Attempts</th><th>Sent</th><th>Acknowledged</th></tr></thead>
            <tbody>
              {deliveries.map((delivery) => (
                <tr key={String(delivery.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{text(delivery.created_at).slice(0, 19).replace("T", " ")}</td>
                  <td>{text(delivery.recipient)}</td>
                  <td style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={text(delivery.subject)}>{text(delivery.subject)}</td>
                  <td><span className={`badge ${delivery.status === "sent" ? "success" : delivery.status === "failed" ? "danger" : delivery.status === "dead_letter" ? "danger" : "warn"}`}>{text(delivery.status)}</span></td>
                  <td>{text(delivery.attempts, "0")}</td>
                  <td>{text(delivery.sent_at, "-")}</td>
                  <td>{text(delivery.acknowledged_at, "-")}</td>
                </tr>
              ))}
              {deliveries.length === 0 && <tr><td colSpan={7} className="muted">No alert deliveries yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Configured recipients</h3>
          {recipients.length === 0 ? <p className="muted">No database recipients configured; environment recipients are used when set.</p> : recipients.map((recipient) => (
            <div key={String(recipient.id)} className="list-row">
              <div><div className="primary">{text(recipient.email)}</div><div className="secondary">{text(recipient.role)} - priority {text(recipient.escalation_priority)}</div></div>
              <span className={`badge ${recipient.active ? "success" : ""}`}>{recipient.active ? "active" : "inactive"}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Add / update recipient</h3>
          <form onSubmit={addRecipient} className="form-grid" style={{ marginTop: 10 }}>
            <div className="field"><label htmlFor="al-email">Email</label><input id="al-email" className="input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} /></div>
            <div className="field"><label htmlFor="al-role">Role</label><select id="al-role" className="select" value={role} onChange={(event) => setRole(event.target.value)}><option value="primary">primary</option><option value="secondary">secondary</option><option value="technical_ops">technical_ops</option><option value="escalation">escalation</option></select></div>
            <div className="field"><label htmlFor="al-reason">Reason (audited)</label><input id="al-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy === "recipient" || !email || reason.trim().length < 4}>{busy === "recipient" ? <Loader2 size={13} className="spin" /> : null} Save recipient</button></div>
          </form>
        </section>
      </div>
    </div>
  );
}

export function AdminChangesetApprovals({ initial }: { initial: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function decide(id: string, decision: "approve" | "reject") {
    if (note.trim().length < 4) { setError("Enter a note/reason of at least 4 characters."); return; }
    setBusy(`${decision}:${id}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest(`/api/admin/security/changesets/${id}`, { method: "POST", body: { decision, note: note.trim() } });
    if (!result.ok) setError(result.error ?? "Could not decide the changeset.");
    else {
      setNotice(`Changeset ${decision === "approve" ? "approved and committed" : "rejected"}.`);
      setItems((prev) => prev.filter((item) => String(item.id) !== id));
      setNote("");
      router.refresh();
    }
    setBusy(null);
  }

  return (
    <div className="glass-card" style={{ display: "grid", gap: 10 }}>
      <h3 style={{ margin: 0 }}>Level 4 changeset approvals (admin)</h3>
      <p className="faint" style={{ fontSize: 12, margin: 0 }}>High-impact changes require administrative approval. The approval dialog shows sanitized summaries, validation results and security status only; no file contents or code diffs.</p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="field"><label htmlFor="adm-change-note">Decision note / reason (audited, min 4 chars)</label><input id="adm-change-note" className="input" value={note} onChange={(event) => setNote(event.target.value)} /></div>
      {items.length === 0 ? <p className="muted">No changesets pending administrative approval.</p> : items.map((item) => {
        const summary = (item.summary ?? {}) as Record<string, unknown>;
        const id = String(item.changeset_id ?? item.id);
        return (
          <div key={String(item.id)} className="quick-tile" style={{ cursor: "default", display: "grid", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 12.5 }}>Changeset {id.slice(0, 8)} - Level {text(item.approval_level ?? summary.approvalLevel)}</strong>
              <span className="badge warn">Pending admin approval</span>
            </div>
            <div style={{ fontSize: 12.5 }}>{text(summary.sanitizedSummary ?? summary.changeSummary, "No sanitized summary available.")}</div>
            <div className="faint" style={{ fontSize: 11.5 }}>{text(summary.changedFileCount, "0")} file(s) - validation {text(summary.validationStatus)} - security {text(summary.securityStatus)}</div>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void decide(id, "approve")}>{busy === `approve:${id}` ? <Loader2 size={13} className="spin" /> : null} Approve</button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void decide(id, "reject")}>Reject</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
