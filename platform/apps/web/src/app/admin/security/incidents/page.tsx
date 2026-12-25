import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listSecurityIncidents } from "@/features/security/security";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security incidents" };

export default async function AdminIncidentsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const incidents = await listSecurityIncidents(null, { limit: 200 });
  return (
    <>
      <div className="admin-head">
        <div><h1>Security incidents</h1><p>Durable incidents created from threat detection, automatic containment and emergency interventions. Open an incident to see the triggering event, recommended action, alert delivery status and lifecycle actions.</p></div>
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1120 }}>
            <thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Title</th><th>Detection reason</th><th>Recommended action</th><th>Containment</th><th>Assigned admin</th><th>Created</th></tr></thead>
            <tbody>
              {incidents.map((incident) => (
                <tr key={String(incident.id)}>
                  <td><Link href={`/admin/security/incidents/${String(incident.id)}`} style={{ textDecoration: "underline" }} className="mono">{String(incident.incident_number)}</Link></td>
                  <td><span className={`badge ${incident.severity === "critical" ? "danger" : incident.severity === "high" ? "warn" : ""}`}>{String(incident.severity)}</span></td>
                  <td><span className={`badge ${["resolved"].includes(String(incident.status)) ? "success" : stringIsOpen(incident.status) ? "danger" : "warn"}`}>{String(incident.status)}</span></td>
                  <td>{String(incident.title)}</td>
                  <td style={{ maxWidth: 240 }}>{String(incident.detection_reason ?? "-")}</td>
                  <td>{String(incident.recommended_action ?? "-")}</td>
                  <td><span className="badge">{String(incident.containment_status ?? "none")}</span></td>
                  <td className="mono" style={{ fontSize: 11 }}>{String(incident.assigned_admin_id ?? "-").slice(0, 12)}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{String(incident.created_at ?? "").slice(0, 19).replace("T", " ")}</td>
                </tr>
              ))}
              {incidents.length === 0 && <tr><td colSpan={9} className="muted">No security incidents.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function stringIsOpen(value: unknown): boolean {
  return ["open", "investigating", "contained", "reopened"].includes(String(value));
}
