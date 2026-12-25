import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { getSessionInvestigation } from "@/features/security/security";
import { AdminIncidentActions } from "@/components/admin/AdminSecurityPanels";
import { AdminLiveSessions, type LiveSessionRow } from "@/components/admin/AdminSecurityPanels";
import { listLiveSessions } from "@/features/security/security";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Session investigation" };

export default async function AdminSessionDetailPage({ params, searchParams }: { params: Promise<{ sessionId: string }>; searchParams: Promise<{ orgId?: string }> }) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const { sessionId } = await params;
  const query = await searchParams;
  const sessionRow = await getStore().getOne<Record<string, unknown>>("editor_sessions", { id: sessionId });
  const orgId = query.orgId ?? (sessionRow?.org_id ? String(sessionRow.org_id) : "");
  const investigation = await getSessionInvestigation({ orgId, sessionId, includeDetails: true });
  const session = investigation.session as Record<string, unknown>;
  const runs = investigation.agentRuns as Array<Record<string, unknown>>;
  const events = investigation.securityEvents as Array<Record<string, unknown>>;
  const live = (await listLiveSessions()).filter((s) => String(s.sessionId) === sessionId);
  void AdminIncidentActions;
  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div className="admin-head">
        <div>
          <h1>Session investigation</h1>
          <p>Session {sessionId} - user {String(session.user_id)} - project {String(session.project_id)} - status {String(session.status)}. {sessionRow ? <Link href="/admin/security/live-sessions" style={{ textDecoration: "underline" }}>Back to live sessions</Link> : null}</p>
        </div>
      </div>
      {live.length > 0 && <AdminLiveSessions sessions={live as unknown as LiveSessionRow[]} />}
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Session timeline</h3>
          {(investigation.events as Array<Record<string, unknown>>).map((event) => (
            <div key={String(event.id)} className="list-row">
              <div><div className="primary">{String(event.event_type)}</div><div className="secondary">{String(event.from_status ?? "-")} to {String(event.to_status ?? "-")}</div></div>
              <span className="secondary" style={{ fontSize: 11 }}>{String(event.created_at ?? "")}</span>
            </div>
          ))}
          {(investigation.events as Array<Record<string, unknown>>).length === 0 && <p className="muted">No session events.</p>}
        </section>
        <section className="glass-card">
          <h3>Permissions &amp; grants</h3>
          {(investigation.permissions as Array<Record<string, unknown>>).map((permission) => (
            <div key={String(permission.id)} className="list-row">
              <div><div className="primary">{String(permission.permission)}</div><div className="secondary">expires {String(permission.expires_at)}</div></div>
              <span className={`badge ${permission.revoked_at ? "danger" : "success"}`}>{permission.revoked_at ? "revoked" : "active"}</span>
            </div>
          ))}
          <h4>Connector grants</h4>
          {(investigation.connectorGrants as Array<Record<string, unknown>>).map((grant) => (
            <div key={String(grant.id)} className="list-row"><div><div className="primary">{String(grant.provider_key)}</div><div className="secondary">{Array.isArray(grant.approved_capabilities) ? (grant.approved_capabilities as unknown[]).join(", ") : "-"}</div></div><span className={`badge ${grant.revoked_at ? "danger" : "success"}`}>{grant.revoked_at ? "revoked" : "active"}</span></div>
          ))}
          <h4>MCP grants</h4>
          {(investigation.mcpGrants as Array<Record<string, unknown>>).map((grant) => (
            <div key={String(grant.id)} className="list-row"><div><div className="primary">Server {String(grant.mcp_connection_id).slice(0, 12)}</div><div className="secondary">{Array.isArray(grant.approved_scopes) ? (grant.approved_scopes as unknown[]).join(", ") : "-"}</div></div><span className={`badge ${grant.revoked_at ? "danger" : "success"}`}>{grant.revoked_at ? "revoked" : "active"}</span></div>
          ))}
        </section>
      </div>
      <section className="glass-card">
        <h3>Agent runs &amp; policy decisions</h3>
        {runs.length === 0 ? <p className="muted">No agent runs for this session.</p> : runs.map((run) => (
          <div key={String(run.id)} className="glass-card" style={{ marginTop: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <strong>{String(run.task_type)} - {String(run.state)}</strong>
              <span className="badge info">approval level {String(run.approval_level)}</span>
            </div>
            <p className="secondary">Summary: {String(run.summary ?? "-")}</p>
            <p className="faint" style={{ fontSize: 11 }}>Tokens {String(run.token_input ?? 0)} in / {String(run.token_output ?? 0)} out · cost {String(run.cost_estimate ?? 0)} · refusal {String(run.refusal ?? false)}</p>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              {(run.steps as Array<Record<string, unknown>> | undefined ?? []).map((step, index) => (
                <span key={index} className={`badge ${step.status === "completed" ? "success" : step.status === "failed" ? "danger" : ""}`} style={{ fontSize: 10.5 }}>{String(step.step_key)}: {String(step.status)}</span>
              ))}
            </div>
            {(run.toolCalls as Array<Record<string, unknown>> | undefined ?? []).length > 0 && (
              <div style={{ marginTop: 8 }}>
                {(run.toolCalls as Array<Record<string, unknown>>).map((call) => (
                  <div key={String(call.id)} className="list-row">
                    <div><div className="primary">{String(call.tool_name)}</div><div className="secondary">{String(call.result_summary ?? "")}</div></div>
                    <span className={`badge ${call.policy_result === "allowed" ? "success" : "danger"}`}>{String(call.policy_result)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </section>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Terminal executions</h3>
          {(investigation.terminalRequests as Array<Record<string, unknown>>).map((request) => (
            <div key={String(request.id)} className="list-row">
              <div><div className="primary">{String(request.operationCategory)} - {String(request.executable)}</div><div className="secondary">{String(request.resultSummary ?? "")} - exit {String(request.exitCode ?? "-")} in {String(request.durationMs ?? "-")} ms</div></div>
              <span className={`badge ${request.status === "succeeded" ? "success" : request.status === "denied" ? "danger" : "warn"}`}>{String(request.status)}</span>
            </div>
          ))}
          {(investigation.terminalRequests as Array<Record<string, unknown>>).length === 0 && <p className="muted">No terminal requests.</p>}
        </section>
        <section className="glass-card">
          <h3>Security events</h3>
          {events.length === 0 ? <p className="muted">No security events for this session.</p> : events.map((event) => (
            <div key={String(event.id)} className="list-row">
              <div><div className="primary">{String(event.event_type)}</div><div className="secondary">{String(event.detection_reason ?? "")}</div></div>
              <span className={`badge ${event.severity === "critical" || event.severity === "high" ? "danger" : "warn"}`}>{String(event.severity)}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
