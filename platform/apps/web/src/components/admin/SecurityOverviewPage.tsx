import Link from "next/link";
import { getStore } from "@getlayers/db";
import { getGlobalControls } from "@/features/security/guard";
import { getIncidentCounts, getSecurityOverview, listBlockedOperations, listLiveSessions, listSecurityIncidents } from "@/features/security/security";
import { listAlertDeliveries } from "@/features/security/alerts";
import { AdminEmergencyPanel } from "@/components/admin/AdminEmergencyPanel";

export async function SecurityOverviewContent() {
  const store = getStore();
  const [overview, incidentCounts, controls, suspendedAccounts, workspaceStates, deliveries, liveSessions, incidents, blocked] = await Promise.all([
    getSecurityOverview(),
    getIncidentCounts(),
    getGlobalControls(),
    store.list<Record<string, unknown>>("account_security_states", { status: "suspended" }, { limit: 100 }),
    store.list<Record<string, unknown>>("workspace_security_states", {}, { limit: 100 }),
    listAlertDeliveries(),
    listLiveSessions(),
    listSecurityIncidents(null, { limit: 8 }),
    listBlockedOperations(),
  ]);
  const cards: Array<[string, number | string]> = [
    ["Active editor sessions", Number(overview.activeEditorSessions ?? 0)],
    ["Active AI agents", Number(overview.activeAiAgents ?? 0)],
    ["Active terminal executions", Number(overview.activeTerminalExecutions ?? 0)],
    ["Active workspaces", Number(overview.activeWorkspaces ?? 0)],
    ["Suspicious sessions", Number(overview.suspiciousSessions ?? 0)],
    ["Blocked commands", Number(overview.blockedCommands ?? 0)],
    ["Policy violations", Number(overview.policyViolations ?? 0)],
    ["Unusual network attempts", Number(overview.unusualNetworkAccessAttempts ?? 0)],
    ["Failed authentication", Number(overview.failedAuthentication ?? 0)],
    ["Revoked tokens", Number(overview.revokedTokens ?? 0)],
    ["Suspended accounts", Number(overview.suspendedAccounts ?? 0)],
    ["Active incidents", Number(overview.activeSecurityIncidents ?? 0)],
    ["Unresolved high alerts", Number(overview.unresolvedHighSeverityAlerts ?? 0)],
    ["Failed alert deliveries", Number(overview.failedAlertDeliveries ?? 0)],
  ];
  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div className="admin-head">
        <div>
          <h1>Security operations centre</h1>
          <p>Real-time operational view derived from live editor sessions, agent runs, terminal executions, security events and incidents. Raw source and terminal output require dedicated security permissions.</p>
        </div>
      </div>
      <div className="usage-grid">
        {cards.map(([label, value]) => (
          <div key={label} className="usage-card"><div className="usage-card-head"><span>{label}</span><b>{value}</b></div></div>
        ))}
      </div>
      {incidentCounts.open || incidentCounts.investigating ? (
        <div className="alert error"><strong>Open incidents:</strong> {Object.entries(incidentCounts).map(([status, count]) => `${status}: ${count}`).join(", ")}. <Link href="/admin/security/incidents" style={{ textDecoration: "underline" }}>Open incident queue</Link></div>
      ) : null}
      <AdminEmergencyPanel initialControls={controls as unknown as Record<string, boolean>} suspendedAccounts={suspendedAccounts} workspaceStates={workspaceStates} />
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Recent incidents</h3>
          {incidents.length === 0 ? <p className="muted">No security incidents recorded.</p> : incidents.map((incident) => (
            <div key={String(incident.id)} className="list-row">
              <div>
                <div className="primary"><Link href={`/admin/security/incidents/${String(incident.id)}`} style={{ textDecoration: "underline" }}>{String(incident.incident_number)} - {String(incident.title)}</Link></div>
                <div className="secondary">{String(incident.detection_reason ?? "")}</div>
              </div>
              <span className={`badge ${incident.severity === "critical" ? "danger" : incident.severity === "high" ? "warn" : ""}`}>{String(incident.severity)}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Recent blocked operations</h3>
          {blocked.length === 0 ? <p className="muted">No blocked operations.</p> : blocked.slice(0, 8).map((op) => (
            <div key={String(op.id)} className="list-row">
              <div><div className="primary">{String(op.eventType)}</div><div className="secondary">{String(op.reason ?? "")}</div></div>
              <span className="badge danger">{String(op.severity)}</span>
            </div>
          ))}
        </section>
      </div>
      <section className="glass-card">
        <h3>Active sessions snapshot</h3>
        <p className="faint" style={{ fontSize: 12 }}>{liveSessions.filter((s) => ["ACTIVE", "IDLE", "RECONNECTING"].includes(String(s.status))).length} active session(s). <Link href="/admin/security/live-sessions" style={{ textDecoration: "underline" }}>Open live sessions</Link> · <Link href="/admin/security/alerts" style={{ textDecoration: "underline" }}>Alert outbox ({deliveries.length})</Link></p>
      </section>
    </div>
  );
}
