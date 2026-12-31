import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";

/** Minimal real-time red-alert indicator payload for the admin shell. */
export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.session.inspect");
    const store = getStore();
    const incidents = await store.list<Record<string, unknown>>("security_incidents", {}, { orderBy: "created_at", ascending: false, limit: 200 });
    const openCritical = incidents.filter((incident) => incident.severity === "critical" && ["open", "investigating", "reopened"].includes(String(incident.status)));
    const latest = openCritical[0] ?? incidents.find((incident) => ["open", "investigating", "reopened"].includes(String(incident.status))) ?? null;
    const deliveries = await store.list<Record<string, unknown>>("security_alert_deliveries", {}, { orderBy: "created_at", ascending: false, limit: 200 });
    const unacknowledged = deliveries.filter((row) => !row.acknowledged_at && ["queued", "pending", "failed", "sent"].includes(String(row.status))).length;
    return jsonOk({
      criticalOpen: openCritical.length,
      openIncidents: incidents.filter((incident) => ["open", "investigating", "reopened"].includes(String(incident.status))).length,
      unacknowledgedAlerts: unacknowledged,
      latestIncident: latest ? { id: String(latest.id), incidentNumber: String(latest.incident_number), title: String(latest.title), severity: String(latest.severity) } : null,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
