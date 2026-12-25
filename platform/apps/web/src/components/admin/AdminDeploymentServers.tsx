"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiRequest, text } from "@/lib/api-client";

type Row = Record<string, unknown>;

export function AdminDeploymentServers({
  servers,
  pools,
  alerts,
  summary,
  showCreate = true,
}: {
  servers: Row[];
  pools: Row[];
  alerts: Row[];
  summary: Record<string, unknown>;
  showCreate?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", hostname: "", originUrl: "", region: "global", weight: "100", maxConcurrentDeployments: "10", healthCheckUrl: "", reason: "" });
  const pool = pools[0] ?? {};
  const [algorithm, setAlgorithm] = useState(String(pool.algorithm ?? "least_load"));
  const [poolReason, setPoolReason] = useState("");
  const [autoFailover, setAutoFailover] = useState(pool.auto_failover !== false);
  const [maxConcurrentDeployments, setMaxConcurrentDeployments] = useState(String(pool.max_concurrent_deployments ?? 50));
  const [maxRetries, setMaxRetries] = useState(String(pool.max_retries ?? 2));

  async function call(key: string, fn: () => Promise<{ ok: boolean; error?: string | null }>, success: string) {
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

  async function createServer(event: React.FormEvent) {
    event.preventDefault();
    if (form.reason.trim().length < 4) { setError("Reason of at least 4 characters is required."); return; }
    const ok = await call("create", async () => {
      const result = await apiRequest("/api/admin/deployment/servers", {
        method: "POST",
        body: {
          action: "create",
          name: form.name.trim(),
          hostname: form.hostname.trim(),
          originUrl: form.originUrl.trim(),
          region: form.region.trim() || "global",
          weight: Math.trunc(Number(form.weight) || 100),
          maxConcurrentDeployments: Math.trunc(Number(form.maxConcurrentDeployments) || 10),
          ...(form.healthCheckUrl.trim() ? { healthCheckUrl: form.healthCheckUrl.trim() } : {}),
          reason: form.reason.trim(),
        },
      });
      return { ok: result.ok, error: result.error };
    }, "Deployment server added.");
    if (ok) setForm({ name: "", hostname: "", originUrl: "", region: "global", weight: "100", maxConcurrentDeployments: "10", healthCheckUrl: "", reason: "" });
  }

  async function postServer(body: Record<string, unknown>, key: string, success: string) {
    return call(key, async () => {
      const result = await apiRequest("/api/admin/deployment/servers", { method: "POST", body });
      return { ok: result.ok, error: result.error };
    }, success);
  }

  async function testHealth(serverId: string) {
    await postServer({ action: "test_health", serverId, reason: "manual health test" }, `health:${serverId}`, "Health check completed.");
  }

  async function drain(serverId: string, drainValue: boolean) {
    const reason = window.prompt(`Reason to ${drainValue ? "drain" : "return to service"} server (audited, elevated permission required)`);
    if (!reason || reason.trim().length < 4) return;
    await postServer({ action: "drain", serverId, drain: drainValue, reason: reason.trim() }, `drain:${serverId}`, drainValue ? "Server draining; new deployments exclude it." : "Server returned to service.");
  }

  async function emergencyFailover(serverId: string) {
    const reason = window.prompt("Break-glass reason for emergency failover (recorded, elevated + MFA/dual approval required)");
    if (!reason || reason.trim().length < 4) return;
    const breakGlassRequestId = window.prompt("Approved break-glass request ID (security_break_glass_requests.id)");
    if (!breakGlassRequestId) return;
    await postServer({ action: "emergency_failover", serverId, reason: reason.trim(), breakGlassRequestId: breakGlassRequestId.trim() }, `emergency:${serverId}`, "Emergency failover executed.");
  }

  async function updateWeight(serverId: string, currentWeight: number) {
    const reason = window.prompt("Reason to update server weight (audited, elevated permission required)");
    if (!reason || reason.trim().length < 4) return;
    const weight = window.prompt("New weight (positive integer)", String(currentWeight));
    if (weight === null) return;
    await postServer({ action: "update", serverId, weight: Math.max(1, Math.trunc(Number(weight) || currentWeight)), reason: reason.trim() }, `weight:${serverId}`, "Server weight updated.");
  }

  async function savePool(event: React.FormEvent) {
    event.preventDefault();
    if (poolReason.trim().length < 4) { setError("Pool reason of at least 4 characters is required."); return; }
    await call("pool", async () => {
      const result = await apiRequest("/api/admin/deployment/load-balancing", {
        method: "POST",
        body: { algorithm, autoFailover, maxConcurrentDeployments: Math.max(1, Math.trunc(Number(maxConcurrentDeployments) || 50)), maxRetries: Math.max(0, Math.min(5, Math.trunc(Number(maxRetries) || 2))), reason: poolReason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Load balancer pool settings saved.");
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="usage-grid">
        <div className="usage-card"><div className="usage-card-head"><span>Servers</span><b>{text(summary.total, "0")}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Healthy</span><b>{text(summary.healthy, "0")}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Draining</span><b>{text(summary.draining, "0")}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Open alerts</span><b>{alerts.filter((a) => a.status === "open").length}</b></div></div>
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/servers/new">Add server</Link>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/servers/drain">Drain controls</Link>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/load-balancing/decisions">Decision log</Link>
      </div>
      <section className="glass-card">
        <h3>Deployment servers</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1100 }}>
            <thead><tr><th>Server</th><th>Region / pool</th><th>Weight</th><th>Capacity</th><th>Health</th><th>Actions</th></tr></thead>
            <tbody>
              {servers.map((server) => {
                const id = String(server.id);
                const healthy = server.isHealthy === true;
                const draining = server.draining === true;
                const maintenance = server.maintenanceMode === true;
                return (
                  <tr key={id}>
                    <td>
                      <Link href={`/admin/deployment/servers/${id}`} className="cell-main">{text(server.name)}</Link>
                      <div className="cell-sub mono">{text(server.hostname)} · {text(server.originUrl, "-")}</div>
                    </td>
                    <td>{text(server.region)}<div className="cell-sub">{text(server.poolKey, "default")}{server.platformManaged ? " · platform" : ""}</div></td>
                    <td>{text(server.weight)}</td>
                    <td>
                      {text(server.activeDeployments)} / {text(server.maxConcurrentDeployments)} deploys
                      <div className="cell-sub">CPU {text(server.cpuPercent)}% · MEM {text(server.memoryPercent)}% · util {text(server.utilizationPct)}%</div>
                    </td>
                    <td>
                      <span className={`badge ${healthy && !maintenance && !draining ? "success" : "warn"}`}>{healthy ? (maintenance ? "maintenance" : draining ? "draining" : "healthy") : "unhealthy"}</span>
                      {server.capacityAlert === true && <div><span className="badge danger">≥80% capacity</span></div>}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `health:${id}`} onClick={() => testHealth(id)}>Test health</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `weight:${id}`} onClick={() => updateWeight(id, Number(server.weight ?? 100))}>Edit weight</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `drain:${id}`} onClick={() => drain(id, !draining)}>{draining ? "Undrain" : "Drain"}</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `emergency:${id}`} onClick={() => emergencyFailover(id)}>Emergency failover</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {servers.length === 0 && <tr><td colSpan={6} className="muted">No deployment servers registered.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {showCreate && (
        <form onSubmit={createServer} className="glass-card" style={{ display: "grid", gap: 12 }}>
          <h3>Add self-hosted server</h3>
          <div className="form-grid">
            <div className="field"><label htmlFor="srv-name">Name</label><input id="srv-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
            <div className="field"><label htmlFor="srv-host">Hostname</label><input id="srv-host" className="input" value={form.hostname} onChange={(e) => setForm({ ...form, hostname: e.target.value })} required /></div>
            <div className="field"><label htmlFor="srv-origin">Origin URL</label><input id="srv-origin" className="input" value={form.originUrl} onChange={(e) => setForm({ ...form, originUrl: e.target.value })} placeholder="https://edge1.example.com" required /></div>
            <div className="field"><label htmlFor="srv-region">Region</label><input id="srv-region" className="input" value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })} /></div>
            <div className="field"><label htmlFor="srv-weight">Weight</label><input id="srv-weight" className="input" value={form.weight} onChange={(e) => setForm({ ...form, weight: e.target.value })} /></div>
            <div className="field"><label htmlFor="srv-max">Max concurrent deployments</label><input id="srv-max" className="input" value={form.maxConcurrentDeployments} onChange={(e) => setForm({ ...form, maxConcurrentDeployments: e.target.value })} /></div>
            <div className="field"><label htmlFor="srv-hc">Health check URL (SSRF validated)</label><input id="srv-hc" className="input" value={form.healthCheckUrl} onChange={(e) => setForm({ ...form, healthCheckUrl: e.target.value })} placeholder="https://edge1.example.com/health" /></div>
            <div className="field"><label htmlFor="srv-reason">Reason (audited)</label><input id="srv-reason" className="input" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required /></div>
          </div>
          <div><button type="submit" className="btn btn-primary" disabled={busy === "create"}>Add server</button></div>
        </form>
      )}
      <form onSubmit={savePool} className="glass-card" style={{ display: "grid", gap: 12 }}>
        <h3>Pool algorithm settings</h3>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="lb-algo">Algorithm</label>
            <select id="lb-algo" className="select" value={algorithm} onChange={(e) => setAlgorithm(e.target.value)}>
              <option value="least_load">least_load</option>
              <option value="least_connections">least_connections</option>
              <option value="weighted_round_robin">weighted_round_robin</option>
              <option value="affinity">affinity</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="lb-reason">Reason (audited)</label>
            <input id="lb-reason" className="input" value={poolReason} onChange={(e) => setPoolReason(e.target.value)} placeholder="Reason for algorithm change" />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="lb-max">Max concurrent deployments (pool)</label>
            <input id="lb-max" className="input" value={maxConcurrentDeployments} onChange={(e) => setMaxConcurrentDeployments(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="lb-retries">Max failover retries (0-5)</label>
            <input id="lb-retries" className="input" value={maxRetries} onChange={(e) => setMaxRetries(e.target.value)} />
          </div>
        </div>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={autoFailover} onChange={(e) => setAutoFailover(e.target.checked)} /> Auto-failover
        </label>
        <div><button type="submit" className="btn btn-primary" disabled={busy === "pool"}>Save pool settings</button></div>
      </form>
    </div>
  );
}
