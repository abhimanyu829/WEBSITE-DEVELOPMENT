import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { listConnectorConnections, listConnectorProviders } from "@/features/connectors/connectors";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security connectors" };

export default async function AdminSecurityConnectorsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("connector.policy.manage");
  const store = getStore();
  const [providers, connections, grants] = await Promise.all([
    listConnectorProviders(),
    store.list<Record<string, unknown>>("user_connector_connections", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("session_connector_grants", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
  ]);
  void listConnectorConnections;
  const activeGrants = grants.filter((g) => !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > Date.now());
  return (
    <>
      <div className="admin-head"><div><h1>Connector security</h1><p>Account-level connections vs session-scoped grants. Tokens are never returned; adapter-less providers stay coming soon. {activeGrants.length} active session grant(s).</p></div></div>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Connections</h3>
          {connections.map((connection) => (
            <div key={String(connection.id)} className="list-row">
              <div><div className="primary">{String(connection.provider_key)} <span className="mono faint" style={{ fontSize: 11 }}>{String(connection.org_id ?? "").slice(0, 10)}</span></div><div className="secondary">{String(connection.external_email ?? connection.external_account_id ?? "account pending")}</div></div>
              <span className={`badge ${connection.status === "connected" ? "success" : "danger"}`}>{String(connection.status)}</span>
            </div>
          ))}
          {connections.length === 0 && <p className="muted">No connector connections stored.</p>}
        </section>
        <section className="glass-card">
          <h3>Providers</h3>
          {providers.map((provider) => (
            <div key={provider.key} className="list-row">
              <div><div className="primary">{provider.name}</div><div className="secondary">{provider.category} · {provider.actions.length} documented action(s)</div></div>
              <span className={`badge ${provider.status === "active" ? "success" : "warn"}`}>{provider.status === "active" ? "Active" : "Coming soon"}</span>
            </div>
          ))}
        </section>
      </div>
      <section className="glass-card" style={{ marginTop: 16 }}>
        <h3>Session-scoped connector grants</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 820 }}>
            <thead><tr><th>Created</th><th>Session</th><th>Provider</th><th>Capabilities</th><th>Expires</th><th>Status</th></tr></thead>
            <tbody>
              {grants.map((grant) => (
                <tr key={String(grant.id)}>
                  <td>{String(grant.created_at ?? "").slice(0, 19).replace("T", " ")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{String(grant.editor_session_id ?? "").slice(0, 12)}</td>
                  <td>{String(grant.provider_key)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{Array.isArray(grant.approved_capabilities) ? (grant.approved_capabilities as unknown[]).join(", ") : "-"}</td>
                  <td>{String(grant.expires_at ?? "-")}</td>
                  <td><span className={`badge ${grant.revoked_at ? "danger" : "success"}`}>{grant.revoked_at ? "revoked" : "active"}</span></td>
                </tr>
              ))}
              {grants.length === 0 && <tr><td colSpan={6} className="muted">No grants recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
