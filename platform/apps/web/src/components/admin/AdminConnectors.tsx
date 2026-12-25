"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Loader2, RefreshCw } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminConnectors({
  providers,
  connections,
  health,
  jobs,
  usage,
  configured,
  configuredProviders,
}: {
  providers: Array<Record<string, unknown>>;
  connections: Array<Record<string, unknown>>;
  health: Array<Record<string, unknown>>;
  jobs: Array<Record<string, unknown>>;
  usage: Array<Record<string, unknown>>;
  configured: boolean;
  configuredProviders: string[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [providerKey, setProviderKey] = useState(String(providers[0]?.key ?? ""));
  const [status, setStatus] = useState("active");
  const [reason, setReason] = useState("");

  async function call(key: string, fn: () => Promise<{ ok: boolean; error: string | null }>, success: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await fn();
    if (!result.ok) {
      setError(result.error ?? "Action failed.");
      setBusy(null);
      return false;
    }
    setNotice(success);
    setBusy(null);
    router.refresh();
    return true;
  }

  async function setStatusForProvider(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("status", async () => {
      const result = await apiRequest("/api/admin/connectors", {
        method: "POST",
        body: { action: "set_status", key: providerKey, status, reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, `Provider ${providerKey} marked ${status}. Providers without a real adapter can never be shown as active.`);
    if (ok) setReason("");
  }

  async function revoke(orgId: string, connectionId: string) {
    const why = window.prompt("Reason to revoke this connection (audited; elevated permission required)");
    if (!why || why.trim().length < 4) return;
    await call(`revoke:${connectionId}`, async () => {
      const result = await apiRequest("/api/admin/connectors", {
        method: "POST",
        body: { action: "revoke_connection", orgId, connectionId, reason: why.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Connection revoked and audited.");
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {!configured && (
        <div className="alert info">
          <span><strong>Connector vault key is not configured.</strong> Set <code>CONNECTOR_VAULT_KEY</code> so user credentials can be encrypted at rest before connections can be stored. Other provider secrets are read from the environment per adapter.</span>
        </div>
      )}
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="usage-grid">
        <div className="usage-card"><div className="usage-card-head"><span>Providers</span><b>{providers.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>With real adapter</span><b>{configuredProviders.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Connections</span><b>{connections.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Jobs</span><b>{jobs.length}</b></div></div>
      </div>

      <section className="glass-card">
        <h3>Provider catalog & status</h3>
        <p>The effective status is always computed: a provider can be displayed active only when a real adapter exists (real auth check + at least one operation). Admins can disable a provider or keep it coming soon; they cannot force an adapter-less provider active.</p>
        <form onSubmit={setStatusForProvider} className="form-row" style={{ marginTop: 12, alignItems: "end" }}>
          <div className="field">
            <label htmlFor="cn-provider">Provider</label>
            <select id="cn-provider" className="select" value={providerKey} onChange={(event) => setProviderKey(event.target.value)}>
              {providers.map((provider) => <option key={String(provider.key)} value={String(provider.key)}>{text(provider.name ?? provider.key)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="cn-status">Requested status</label>
            <select id="cn-status" className="select" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="active">active</option>
              <option value="coming_soon">coming_soon</option>
              <option value="disabled">disabled</option>
            </select>
          </div>
          <div className="field" style={{ flex: 1 }}><label htmlFor="cn-reason">Reason (audited)</label><input id="cn-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "status" || !providerKey || reason.trim().length < 4}>{busy === "status" ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} Save status</button>
        </form>
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Provider</th><th>Category</th><th>Adapter</th><th>Stored status</th><th>Effective status</th></tr></thead>
            <tbody>
              {providers.map((provider) => {
                const key = String(provider.key);
                const hasAdapter = configuredProviders.includes(key);
                const stored = String(provider.status ?? "coming_soon");
                const effective = hasAdapter && stored === "active" && provider.enabled !== false ? "active" : stored === "disabled" ? "disabled" : "coming_soon";
                return (
                  <tr key={key}>
                    <td><div className="cell-main">{text(provider.name ?? key)}</div><div className="cell-sub mono">{key}</div></td>
                    <td>{text(provider.category, "-")}</td>
                    <td><span className={`badge ${hasAdapter ? "success" : "warn"}`}>{hasAdapter ? "adapter" : "none"}</span></td>
                    <td>{stored}</td>
                    <td><span className={`badge ${effective === "active" ? "success" : effective === "disabled" ? "danger" : "warn"}`}>{effective === "active" ? "Active" : effective === "disabled" ? "Disabled" : "Coming soon"}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="glass-card">
        <h3>Connections</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 860 }}>
            <thead><tr><th>Workspace</th><th>Provider</th><th>Account</th><th>Status</th><th>Last tested</th><th /></tr></thead>
            <tbody>
              {connections.map((row) => (
                <tr key={String(row.id)}>
                  <td className="mono" style={{ fontSize: 11.5 }}>{text(row.org_id).slice(0, 14)}...</td>
                  <td>{text(row.provider_key)}</td>
                  <td>{text(row.external_email ?? row.external_account_id, "-")}</td>
                  <td><span className={`badge ${row.status === "connected" ? "success" : row.status === "revoked" ? "danger" : "warn"}`}>{text(row.status)}</span></td>
                  <td>{text(row.last_tested_at, "never")}</td>
                  <td>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `revoke:${String(row.id)}` || row.status === "revoked"} onClick={() => revoke(String(row.org_id), String(row.id))}>
                      <Ban size={13} /> Revoke
                    </button>
                  </td>
                </tr>
              ))}
              {connections.length === 0 && <tr><td colSpan={6} className="muted">No connections stored.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Health checks</h3>
          {health.length === 0 ? <p className="muted">No health checks recorded.</p> : health.slice(0, 15).map((row) => (
            <div key={String(row.id)} className="list-row">
              <div><div className="primary">{text(row.provider_key)} - {text(row.status ?? row.result)}</div><div className="secondary">{text(row.created_at, "-")}</div></div>
              <span className={`badge ${row.ok || row.status === "healthy" || row.status === "ok" ? "success" : "danger"}`}>{row.ok ? "ok" : text(row.status ?? row.result)}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Recent jobs</h3>
          {jobs.length === 0 ? <p className="muted">No execution jobs yet.</p> : jobs.slice(0, 15).map((row) => (
            <div key={String(row.id)} className="list-row">
              <div><div className="primary">{text(row.provider_key)} - {text(row.action_key ?? row.action)}</div><div className="secondary">{text(row.created_at, "-")}</div></div>
              <span className={`badge ${row.status === "succeeded" ? "success" : row.status === "failed" ? "danger" : "warn"}`}>{text(row.status)}</span>
            </div>
          ))}
        </section>
      </div>

      {usage.length > 0 && (
        <section className="glass-card">
          <h3>Usage events</h3>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data-table" style={{ minWidth: 720 }}>
              <thead><tr><th>When</th><th>Provider</th><th>Workspace</th><th>Action</th><th>Credits / units</th></tr></thead>
              <tbody>
                {usage.slice(0, 50).map((row) => (
                  <tr key={String(row.id)}>
                    <td>{text(row.created_at, "-")}</td>
                    <td>{text(row.provider_key)}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{text(row.org_id, "-").slice(0, 14)}</td>
                    <td>{text(row.action_key ?? row.event_type, "-")}</td>
                    <td>{text(row.units ?? row.credits ?? row.quantity, "-")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
