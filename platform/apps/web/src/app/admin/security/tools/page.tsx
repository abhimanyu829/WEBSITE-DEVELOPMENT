import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listConnectorProviders } from "@/features/connectors/connectors";
import { getStore } from "@getlayers/db";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security tools" };

export default async function AdminSecurityToolsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.policy.manage");
  await ensureAgentSeed();
  const [providers, skills, grants] = await Promise.all([
    listConnectorProviders(),
    getStore().list<Record<string, unknown>>("agent_skills", {}, { limit: 200 }),
    getStore().list<Record<string, unknown>>("session_connector_grants", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  return (
    <>
      <div className="admin-head">
        <div><h1>Tool &amp; capability governance</h1><p>Connector providers (active only with a real adapter), skill registry status and session-scoped connector grants. All external capability calls pass through the unified tool gateway with identity, entitlement, grant and output checks.</p></div>
      </div>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Connector providers</h3>
          {providers.map((provider) => (
            <div key={provider.key} className="list-row">
              <div><div className="primary">{provider.name} <span className="mono faint" style={{ fontSize: 11 }}>{provider.key}</span></div><div className="secondary">{provider.category} · {provider.actions.length} action(s)</div></div>
              <span className={`badge ${provider.status === "active" ? "success" : "warn"}`}>{provider.status === "active" ? "Adapter available" : "Coming soon"}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Skills registry</h3>
          {skills.map((skill) => (
            <div key={String(skill.id)} className="list-row">
              <div><div className="primary">{String(skill.name)} <span className="mono faint" style={{ fontSize: 11 }}>v{String(skill.version)}</span></div><div className="secondary">hash {String(skill.manifest_hash).slice(0, 12)}...</div></div>
              <span className={`badge ${["built_in", "approved"].includes(String(skill.status)) ? "success" : String(skill.status) === "pending" ? "warn" : "danger"}`}>{String(skill.status)}</span>
            </div>
          ))}
        </section>
      </div>
      <section className="glass-card" style={{ marginTop: 16 }}>
        <h3>Recent session connector grants</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead><tr><th>Created</th><th>Session</th><th>Provider</th><th>Capabilities</th><th>Expires</th><th>Status</th></tr></thead>
            <tbody>
              {grants.map((grant) => (
                <tr key={String(grant.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{String(grant.created_at ?? "").slice(0, 19).replace("T", " ")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{String(grant.editor_session_id ?? "").slice(0, 12)}</td>
                  <td>{String(grant.provider_key)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{Array.isArray(grant.approved_capabilities) ? (grant.approved_capabilities as unknown[]).join(", ") : "-"}</td>
                  <td>{String(grant.expires_at ?? "-")}</td>
                  <td><span className={`badge ${grant.revoked_at ? "danger" : "success"}`}>{grant.revoked_at ? "revoked" : "active"}</span></td>
                </tr>
              ))}
              {grants.length === 0 && <tr><td colSpan={6} className="muted">No session connector grants recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
