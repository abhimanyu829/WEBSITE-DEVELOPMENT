import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { listConnectorConnections, listConnectorEvents, listConnectorProviders, listConnectorWorkflows } from "@/features/connectors/connectors";
import { IntegrationsPanel } from "@/components/dashboard/IntegrationsPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Integrations" };

export default async function IntegrationsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [providers, connections, events, workflows] = await Promise.all([
    listConnectorProviders(),
    listConnectorConnections(auth.orgId, { userId: auth.userId }),
    listConnectorEvents(auth.orgId, 100),
    listConnectorWorkflows(auth.orgId),
  ]);
  const active = providers.filter((provider) => provider.status === "active").length;
  const comingSoon = providers.filter((provider) => provider.status !== "active");

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Integrations</span>
          <h1>Connectors and workflows.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>
            Connect real external accounts through tested adapters, then run actions and multi-step workflows. Providers without a working adapter are marked coming soon and cannot be connected.
          </p>
        </div>
      </div>

      <div className="usage-grid" style={{ marginBottom: 24 }}>
        <div className="usage-card"><div className="usage-card-head"><span>Active providers</span><b>{active}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Connected accounts</span><b>{connections.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Workflows</span><b>{workflows.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Coming soon</span><b>{comingSoon.length}</b></div></div>
      </div>

      <div style={{ marginBottom: 26 }}>
        <IntegrationsPanel providers={providers} connections={connections} events={events} workflows={workflows} />
      </div>

      <section className="glass-card">
        <h3>Provider catalog</h3>
        <p>Unavailable providers are listed as coming soon and stay non-connectable until an adapter with a real credential test and at least one operation ships.</p>
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead><tr><th>Provider</th><th>Category</th><th>Actions</th><th>Auth</th><th>Status</th></tr></thead>
            <tbody>
              {providers.map((provider) => (
                <tr key={provider.key}>
                  <td><div className="cell-main">{provider.name}</div><div className="cell-sub">{provider.description}</div></td>
                  <td>{provider.category}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{provider.actions.length > 0 ? provider.actions.slice(0, 4).join(", ") : "No operations yet"}</td>
                  <td>{provider.authMethods.join(", ")}</td>
                  <td><span className={`badge ${provider.status === "active" ? "success" : "warn"}`}>{provider.status === "active" ? "Active" : "Coming soon"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
