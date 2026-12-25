import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listDeploymentProviders } from "@getlayers/deploy";
import { getSandboxProvider } from "@getlayers/sandbox";
import { getStore } from "@getlayers/db";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Providers" };

export default async function AdminProvidersPage() {
  await requirePlatformAdminPage();
  const [sandboxHealth, flags, stats] = await Promise.all([getSandboxProvider().health(), getStore().listFeatureFlags(), getStore().getPlatformStats()]);
  const deployProviders = listDeploymentProviders();
  const flagMap = Object.fromEntries(flags.map((flag) => [flag.key, flag.enabled]));
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Providers & health</h1>
          <p>Deployment provider configuration, sandbox runtime health and default selection. Providers fail closed when credentials are missing; no silent fallback to a different provider occurs.</p>
        </div>
      </div>
      <div className="two-col">
        <section className="glass-card">
          <h3>Deployment providers</h3>
          <div className="table-wrap" style={{ border: 0, marginTop: 12 }}>
            <table className="data-table" style={{ minWidth: 480 }}>
              <thead>
                <tr><th>Provider</th><th>Configured</th><th>Role</th></tr>
              </thead>
              <tbody>
                {deployProviders.map((provider) => (
                  <tr key={provider.name}>
                    <td><div className="cell-main">{provider.label}</div><div className="cell-sub mono">{provider.name}</div></td>
                    <td><span className={`badge ${provider.configured ? "success" : "warn"}`}>{provider.configured ? "Ready" : "Missing credentials"}</span></td>
                    <td>{provider.name === env.defaultDeployProvider ? <span className="badge info">Default</span> : <span className="faint">Optional</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>
            Default deploy provider: <code>{env.defaultDeployProvider}</code>. Override with <code>DEFAULT_DEPLOY_PROVIDER</code>. Vercel requires <code>VERCEL_TOKEN</code>; Cloudflare Pages adapter is on the Phase 9 expansion path.
          </p>
        </section>
        <div style={{ display: "grid", gap: 16 }}>
          <section className="glass-card">
            <h3>Sandbox runtime</h3>
            <dl className="kv" style={{ marginTop: 12 }}>
              <dt>Provider</dt><dd>{getSandboxProvider().name}</dd>
              <dt>Health</dt><dd><span className={`badge ${sandboxHealth.ok ? "success" : "danger"}`}>{sandboxHealth.ok ? "Healthy" : "Unavailable"}</span></dd>
              <dt>Detail</dt><dd>{sandboxHealth.detail}</dd>
              <dt>Remote service</dt><dd>{env.isDemoMode ? "Not required in demo mode" : "Configured via SANDBOX_SERVICE_URL + SANDBOX_SERVICE_TOKEN"}</dd>
            </dl>
          </section>
          <section className="glass-card">
            <h3>Provider-affecting flags</h3>
            <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
              {["deployments", "mcp", "premium_models", "maintenance_mode"].map((key) => (
                <div key={key} className="list-row" style={{ padding: "8px 0" }}>
                  <span className="primary mono" style={{ fontSize: 12 }}>{key}</span>
                  <span className={`badge ${flagMap[key] ? "success" : ""}`}>{flagMap[key] ? "On" : "Off"}</span>
                </div>
              ))}
            </div>
            <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>Deployments recorded: {stats.deployments} · AI runs: {stats.runs}</p>
          </section>
        </div>
      </div>
    </>
  );
}
