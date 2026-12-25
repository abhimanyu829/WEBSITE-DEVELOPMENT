import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getSecurityPolicyView, listSecurityEvents, listSecurityIncidents } from "@/features/security/security";
import { getStore } from "@getlayers/db";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Threat detection" };

export default async function AdminThreatDetectionPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const [view, events, incidents] = await Promise.all([getSecurityPolicyView(), getStore().list<Record<string, unknown>>("security_events", {}, { orderBy: "created_at", ascending: false, limit: 100 }), listSecurityIncidents(null, { limit: 50 })]);
  const rules = Array.isArray(view.rules) ? (view.rules as Array<Record<string, unknown>>) : [];
  const categories = ["terminal_abuse", "network_abuse", "agent_misuse", "account_abuse", "development_abuse"];
  return (
    <>
      <div className="admin-head">
        <div><h1>Threat detection</h1><p>Detectors for terminal abuse, network abuse, agent misuse, account abuse and development abuse with transparent risk scoring and response rules. No unexplained warnings: every incident links to its triggering event.</p></div>
      </div>
      <div className="usage-grid">
        {categories.map((category) => (
          <div key={category} className="usage-card"><div className="usage-card-head"><span>{category.replace(/_/g, " ")}</span><b>{events.filter((e) => e.category === category).length}</b></div></div>
        ))}
      </div>
      <section className="glass-card" style={{ marginTop: 16 }}>
        <h3>Response rules (priority order)</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead><tr><th>Rule</th><th>Category</th><th>Min severity</th><th>Min confidence</th><th>Min risk</th><th>Action</th><th>Auto-contain</th></tr></thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={String(rule.id ?? rule.key)}>
                  <td className="mono">{String(rule.key)}</td><td>{String(rule.category)}</td><td>{String(rule.min_severity)}</td><td>{String(rule.min_confidence)}</td><td>{String(rule.min_risk_score)}</td>
                  <td><span className="badge info">{String(rule.action)}</span></td>
                  <td>{rule.action === "contain" && rule.require_human === false ? <span className="badge danger">critical only</span> : <span className="badge">human review</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="dash-panels" style={{ marginTop: 16 }}>
        <section className="glass-card">
          <h3>Recent security events</h3>
          {events.slice(0, 20).map((event) => (
            <div key={String(event.id)} className="list-row">
              <div><div className="primary">{String(event.event_type)} <span className="badge">{String(event.category)}</span></div><div className="secondary">{String(event.detection_reason ?? "")}</div></div>
              <span className={`badge ${event.severity === "critical" ? "danger" : event.severity === "high" ? "warn" : ""}`}>{String(event.severity)} · {String(event.risk_score ?? 0)}</span>
            </div>
          ))}
          {events.length === 0 && <p className="muted">No security events recorded.</p>}
        </section>
        <section className="glass-card">
          <h3>Recent incidents</h3>
          {incidents.slice(0, 12).map((incident) => (
            <div key={String(incident.id)} className="list-row">
              <div><div className="primary">{String(incident.incident_number)} - {String(incident.title)}</div><div className="secondary">{String(incident.detection_reason ?? "")}</div></div>
              <span className={`badge ${incident.severity === "critical" ? "danger" : "warn"}`}>{String(incident.severity)}</span>
            </div>
          ))}
          {incidents.length === 0 && <p className="muted">No incidents.</p>}
        </section>
      </div>
    </>
  );
}
