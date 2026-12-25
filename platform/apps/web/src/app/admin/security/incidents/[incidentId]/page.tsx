import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { getSecurityIncident } from "@/features/security/security";
import { AdminIncidentActions, AdminIncidentContainment } from "@/components/admin/AdminSecurityPanels";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security incident" };

export default async function AdminIncidentDetailPage({ params }: { params: Promise<{ incidentId: string }> }) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const { incidentId } = await params;
  const row = await getStore().getOne<Record<string, unknown>>("security_incidents", { id: incidentId });
  if (!row) return <div className="alert error">Incident not found.</div>;
  const investigation = await getSecurityIncident(String(row.org_id), incidentId);
  const incident = investigation.incident as Record<string, unknown>;
  const primaryEvent = investigation.primaryEvent as Record<string, unknown> | null;
  const alerts = investigation.alerts as Array<Record<string, unknown>>;
  const revocations = Array.isArray(investigation.revocations) ? (investigation.revocations as Array<Record<string, unknown>>) : [];
  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div className="admin-head">
        <div>
          <h1><span className="badge danger" style={{ marginRight: 8 }}>{String(incident.severity)}</span>{String(incident.incident_number)} - {String(incident.title)}</h1>
          <p><Link href="/admin/security/incidents" style={{ textDecoration: "underline" }}>Back to incidents</Link></p>
        </div>
      </div>
      <AdminIncidentActions incidentId={String(incident.id)} status={String(incident.status)} orgId={String(incident.org_id)} />
      <AdminIncidentContainment
        orgId={String(incident.org_id)}
        sessionId={primaryEvent?.editor_session_id ? String(primaryEvent.editor_session_id) : null}
        userId={primaryEvent?.actor_user_id ? String(primaryEvent.actor_user_id) : null}
        projectId={primaryEvent?.project_id ? String(primaryEvent.project_id) : null}
      />
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Detection transparency</h3>
          <dl className="kv">
            <dt>Detection time</dt><dd>{String(incident.created_at ?? "")}</dd>
            <dt>Explanation</dt><dd>{String(incident.detection_reason ?? "-")}</dd>
            <dt>Recommended action</dt><dd>{String(incident.recommended_action ?? "-")}</dd>
            <dt>Containment status</dt><dd>{String(incident.containment_status ?? "none")}</dd>
            <dt>Assigned admin</dt><dd className="mono">{String(incident.assigned_admin_id ?? "-")}</dd>
            <dt>Acknowledged</dt><dd>{String(incident.acknowledged_at ?? "-")}</dd>
            <dt>Contained</dt><dd>{String(incident.contained_at ?? "-")}</dd>
            <dt>Resolved</dt><dd>{String(incident.resolved_at ?? "-")}</dd>
            <dt>Resolution</dt><dd>{String(incident.resolution_summary ?? "-")}</dd>
          </dl>
        </section>
        <section className="glass-card">
          <h3>Triggering event</h3>
          {primaryEvent ? (
            <dl className="kv">
              <dt>Event type</dt><dd>{String(primaryEvent.event_type)}</dd>
              <dt>Category</dt><dd>{String(primaryEvent.category)}</dd>
              <dt>Severity</dt><dd>{String(primaryEvent.severity)}</dd>
              <dt>Risk score</dt><dd>{String(primaryEvent.risk_score)}</dd>
              <dt>Confidence</dt><dd>{String(primaryEvent.confidence)}</dd>
              <dt>Confidence detail</dt><dd>{String(primaryEvent.detection_reason ?? "-")}</dd>
              <dt>Policy result</dt><dd>{String(primaryEvent.policy_result ?? "-")}</dd>
              <dt>Session</dt><dd className="mono">{String(primaryEvent.editor_session_id ?? "-")}</dd>
              <dt>Project</dt><dd className="mono">{String(primaryEvent.project_id ?? "-")}</dd>
              <dt>Tool</dt><dd>{String(primaryEvent.tool_name ?? "-")}</dd>
              <dt>Containment</dt><dd>{String(primaryEvent.containment_status ?? "none")}</dd>
              {primaryEvent.detail ? <><dt>Redacted detail</dt><dd className="mono" style={{ fontSize: 11, overflowWrap: "anywhere" }}>{JSON.stringify(primaryEvent.detail)}</dd></> : null}
            </dl>
          ) : <p className="muted">No primary event linked.</p>}
          {primaryEvent?.editor_session_id ? <Link href={`/admin/security/live-sessions/${String(primaryEvent.editor_session_id)}?orgId=${encodeURIComponent(String(incident.org_id))}`} className="btn btn-ghost btn-sm" style={{ marginTop: 10 }}>Inspect affected session &amp; containment controls</Link> : null}
        </section>
      </div>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Alert deliveries</h3>
          {alerts.length === 0 ? <p className="muted">No alerts queued for this incident.</p> : alerts.map((alert) => (
            <div key={String(alert.id)} className="list-row">
              <div><div className="primary">{String(alert.recipient)} - {String(alert.subject)}</div><div className="secondary">attempts {String(alert.attempts)} · {String(alert.last_error ?? "")}</div></div>
              <span className={`badge ${alert.status === "sent" ? "success" : alert.status === "failed" || alert.status === "dead_letter" ? "danger" : "warn"}`}>{String(alert.status)}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Related revocations</h3>
          {revocations.length === 0 ? <p className="muted">No revocation events recorded.</p> : revocations.slice(0, 10).map((revocation) => (
            <div key={String(revocation.id)} className="list-row">
              <div><div className="primary">{String(revocation.revocation_reason)}</div><div className="secondary">session {String(revocation.editor_session_id ?? "-").slice(0, 12)}</div></div>
              <span className={`badge ${revocation.revocation_status === "complete" ? "success" : "warn"}`}>{String(revocation.revocation_status)}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
