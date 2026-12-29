import type { Metadata } from "next";
import Link from "next/link";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";
import { resolveStudioSession } from "@/features/studio/session-bootstrap";
import { getEditorSessionView } from "@/features/agent/sessions";
import { listSessionGrants } from "@/features/skills/grants";
import { listSecurityEvents } from "@/features/security/security";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio security" };

export default async function StudioSecurityPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/security`);
  await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.access");
  const session = await resolveStudioSession(auth, projectId);
  const [view, grants, events] = await Promise.all([
    getEditorSessionView(auth, session.id),
    listSessionGrants(auth, session.id),
    listSecurityEvents(auth.orgId, { sessionId: session.id, limit: 20 }),
  ]);
  const connectorGrants = Array.isArray(grants.connectorGrants) ? (grants.connectorGrants as Array<Record<string, unknown>>) : [];
  const mcpGrants = Array.isArray(grants.mcpGrants) ? (grants.mcpGrants as Array<Record<string, unknown>>) : [];
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="glass-card">
        <h3>Session security</h3>
        <dl className="kv" style={{ marginTop: 10 }}>
          <dt>Session status</dt><dd>{view.status}</dd>
          <dt>Workspace runtime</dt><dd>{view.workspaceStatus ?? "-"}</dd>
          <dt>Risk score</dt><dd>{view.riskScore >= 60 ? `${view.riskScore} (flagged for review)` : view.riskScore}</dd>
          <dt>Active permissions</dt><dd>{view.permissions} short-lived session permission(s)</dd>
          <dt>Connector grants</dt><dd>{connectorGrants.filter((g) => g.active).length} active of {connectorGrants.length}</dd>
          <dt>MCP grants</dt><dd>{mcpGrants.filter((g) => g.active).length} active of {mcpGrants.length}</dd>
        </dl>
        <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>Permissions and grants are short-lived, session-scoped and revoked when the session ends or an administrator activates a kill switch. Administrators can inspect security events; raw source and terminal output are restricted.</p>
        <Link href="/dashboard/notifications" className="btn btn-ghost btn-sm">Security notifications</Link>
      </div>
      <div className="glass-card">
        <h3>Session security events</h3>
        {events.length === 0 ? <p className="muted">No security events recorded for this session.</p> : events.map((event) => (
          <div key={String(event.id)} className="list-row">
            <div>
              <div className="primary">{String(event.event_type)}</div>
              <div className="secondary">{String(event.detection_reason ?? "")}</div>
              <div className="faint" style={{ fontSize: 11 }}>{String(event.created_at ?? "")}</div>
            </div>
            <span className={`badge ${event.severity === "critical" || event.severity === "high" ? "danger" : event.severity === "low" ? "warn" : ""}`}>{String(event.severity)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
