"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Server, Wrench } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminInfrastructure({
  providers,
  pools,
  servers,
  regions,
  capacity,
  alerts,
  incidents,
  suspensions,
}: {
  providers: Array<Record<string, unknown>>;
  pools: Array<Record<string, unknown>>;
  servers: Array<Record<string, unknown>>;
  regions: Array<Record<string, unknown>>;
  capacity: Array<Record<string, unknown>>;
  alerts: Array<Record<string, unknown>>;
  incidents: Array<Record<string, unknown>>;
  suspensions: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [alertStatus, setAlertStatus] = useState<"open" | "acknowledged" | "resolved">("acknowledged");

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

  async function toggleServer(serverId: string, maintenance: boolean) {
    const reason = window.prompt(`Reason to ${maintenance ? "put server into maintenance" : "return server to service"} (audited; elevated permission required)`);
    if (!reason || reason.trim().length < 4) return;
    await call(`server:${serverId}`, async () => {
      const result = await apiRequest("/api/admin/infrastructure", {
        method: "POST",
        body: { action: "update_server", serverId, maintenance, reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, `Server maintenance=${maintenance}.`);
  }

  async function updatePool(poolId: string, maintenance: boolean, currentCapacity: number) {
    const reason = window.prompt(`Reason for updating pool (audited; elevated permission required)`);
    if (!reason || reason.trim().length < 4) return;
    const cap = window.prompt("Pool capacity (integer)", String(currentCapacity));
    if (cap === null) return;
    await call(`pool:${poolId}`, async () => {
      const result = await apiRequest("/api/admin/infrastructure", {
        method: "POST",
        body: { action: "update_pool", poolId, maintenance, capacity: Math.max(0, Math.trunc(Number(cap) || 0)), reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Deployment pool updated.");
  }

  async function updateAlert(alertId: string) {
    const reason = window.prompt(`Reason to mark alert ${alertStatus} (audited; elevated permission required)`);
    if (!reason || reason.trim().length < 4) return;
    await call(`alert:${alertId}`, async () => {
      const result = await apiRequest("/api/admin/infrastructure", {
        method: "POST",
        body: { action: "update_alert", alertId, status: alertStatus, reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, `Alert marked ${alertStatus}.`);
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="usage-grid">
        <div className="usage-card"><div className="usage-card-head"><span>Providers</span><b>{providers.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Pools</span><b>{pools.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Servers</span><b>{servers.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Open alerts</span><b>{alerts.filter((row) => row.status === "open").length}</b></div></div>
      </div>

      <section className="glass-card">
        <h3><Server size={15} style={{ verticalAlign: "-2px" }} /> Deployment providers</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 720 }}>
            <thead><tr><th>Provider</th><th>Type</th><th>Priority</th><th>Status</th><th>Capabilities</th></tr></thead>
            <tbody>
              {providers.map((row) => (
                <tr key={String(row.id)}>
                  <td><div className="cell-main">{text(row.name)}</div><div className="cell-sub mono">{text(row.key ?? row.id)}</div></td>
                  <td>{text(row.type)}</td>
                  <td>{text(row.priority)}</td>
                  <td><span className={`badge ${row.status === "active" ? "success" : "warn"}`}>{text(row.status)}</span></td>
                  <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(row.capabilities ?? {})}</td>
                </tr>
              ))}
              {providers.length === 0 && <tr><td colSpan={5} className="muted">No deployment providers configured.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Server pools</h3>
          {pools.length === 0 ? <p className="muted">No server pools.</p> : pools.map((pool) => (
            <div key={String(pool.id)} className="list-row">
              <div>
                <div className="primary">{text(pool.name)} <span className={`badge ${pool.maintenance ? "warn" : pool.status === "active" ? "success" : ""}`}>{pool.maintenance ? "maintenance" : text(pool.status)}</span></div>
                <div className="secondary">Capacity {text(pool.capacity)} - provider {text(pool.provider_key ?? pool.provider_id, "-")} - priority {text(pool.priority)}</div>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `pool:${String(pool.id)}`} onClick={() => updatePool(String(pool.id), !pool.maintenance, Number(pool.capacity ?? 0))}>
                <Wrench size={13} /> Edit
              </button>
            </div>
          ))}
        </section>

        <section className="glass-card">
          <h3>Servers</h3>
          {servers.length === 0 ? <p className="muted">No dedicated servers registered.</p> : servers.map((server) => (
            <div key={String(server.id)} className="list-row">
              <div>
                <div className="primary">{text(server.hostname)} <span className={`badge ${server.maintenance ? "warn" : server.status === "online" || server.status === "active" ? "success" : ""}`}>{server.maintenance ? "maintenance" : text(server.status)}</span></div>
                <div className="secondary">{text(server.region, "-")} - {text(server.ip_address ?? server.host, "-")} - vCPU {text(server.vcpu ?? server.cpu, "-")} / RAM {text(server.memory_mb ?? server.memory, "-")}</div>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `server:${String(server.id)}`} onClick={() => toggleServer(String(server.id), !server.maintenance)}>
                <Wrench size={13} /> {server.maintenance ? "Return to service" : "Maintenance"}
              </button>
            </div>
          ))}
        </section>
      </div>

      <section className="glass-card">
        <h3>System alerts</h3>
        <div className="form-row" style={{ alignItems: "end", marginBottom: 12 }}>
          <div className="field" style={{ maxWidth: 240 }}>
            <label htmlFor="inf-alert-status">Decision status</label>
            <select id="inf-alert-status" className="select" value={alertStatus} onChange={(event) => setAlertStatus(event.target.value as "open" | "acknowledged" | "resolved")}>
              <option value="acknowledged">acknowledged</option>
              <option value="resolved">resolved</option>
              <option value="open">open</option>
            </select>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead><tr><th>When</th><th>Title</th><th>Severity</th><th>Status</th><th /></tr></thead>
            <tbody>
              {alerts.map((alert) => (
                <tr key={String(alert.id)}>
                  <td>{text(alert.created_at, "-")}</td>
                  <td>{text(alert.title ?? alert.message ?? alert.alert_type)}</td>
                  <td><span className={`badge ${alert.severity === "critical" ? "danger" : alert.severity === "warning" ? "warn" : "info"}`}>{text(alert.severity, "-")}</span></td>
                  <td>{text(alert.status)}</td>
                  <td><button type="button" className="btn btn-ghost btn-sm" disabled={busy === `alert:${String(alert.id)}`} onClick={() => updateAlert(String(alert.id))}>Update</button></td>
                </tr>
              ))}
              {alerts.length === 0 && <tr><td colSpan={5} className="muted">No system alerts.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Incidents</h3>
          {incidents.length === 0 ? <p className="muted">No operational incidents.</p> : incidents.slice(0, 15).map((row) => (
            <div key={String(row.id)} className="list-row">
              <div><div className="primary">{text(row.title ?? row.summary ?? row.incident_type)}</div><div className="secondary">{text(row.created_at, "-")}</div></div>
              <span className={`badge ${row.status === "resolved" ? "success" : row.status === "open" ? "danger" : "warn"}`}>{text(row.status)}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Capacity & susp</h3>
          {capacity.length === 0 && suspensions.length === 0 ? <p className="muted">No capacity records or suspensions.</p> : null}
          {capacity.slice(0, 8).map((row) => (
            <div key={String(row.id)} className="list-row">
              <div><div className="primary">Capacity: {text(row.available_slots ?? row.available, "-")} / {text(row.total_slots ?? row.total, "-")}</div><div className="secondary">{text(row.recorded_at ?? row.created_at, "-")}</div></div>
            </div>
          ))}
          {suspensions.slice(0, 8).map((row) => (
            <div key={String(row.id)} className="list-row">
              <div><div className="primary">Suspended deployment <span className="mono" style={{ fontSize: 11 }}>{text(row.deployment_id).slice(0, 12)}</span></div><div className="secondary">{text(row.reason)}</div></div>
              <span className={`badge ${row.lifted_at ? "success" : "warn"}`}>{row.lifted_at ? "lifted" : "active"}</span>
            </div>
          ))}
        </section>
      </div>

      <section className="glass-card">
        <h3>Regions</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 560 }}>
            <thead><tr><th>Region</th><th>Provider</th><th>Status</th></tr></thead>
            <tbody>
              {regions.map((row) => (
                <tr key={String(row.id)}>
                  <td>{text(row.name ?? row.region_key ?? row.code)}</td>
                  <td>{text(row.provider_key ?? row.provider, "-")}</td>
                  <td><span className={`badge ${row.status === "active" ? "success" : "warn"}`}>{text(row.status, "-")}</span></td>
                </tr>
              ))}
              {regions.length === 0 && <tr><td colSpan={3} className="muted">No regions configured.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
