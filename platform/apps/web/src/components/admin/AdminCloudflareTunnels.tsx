"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest, text } from "@/lib/api-client";

type Row = Record<string, unknown>;

export function AdminCloudflareTunnels({
  tunnels,
  routes,
  dnsRecords,
  envPresence,
  summary,
}: {
  tunnels: Row[];
  routes: Row[];
  dnsRecords: Row[];
  envPresence: Array<{ name: string; configured: boolean }>;
  summary: Record<string, unknown>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [createForm, setCreateForm] = useState({ tunnelName: "", tunnelId: "", tokenEnvVar: "main", fallbackMode: "service_unavailable", fallbackOriginUrl: "", reason: "" });
  const [routeForm, setRouteForm] = useState({ tunnelRowId: String(tunnels[0]?.id ?? ""), orgId: "", hostname: "", originService: "", originTargetType: "self_hosted_server", originTargetId: "", allowCustomHostname: false, reason: "" });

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

  async function post(body: Row, key: string, success: string) {
    return call(key, async () => {
      const result = await apiRequest("/api/admin/domains/cloudflare-tunnels", { method: "POST", body });
      return { ok: result.ok, error: result.error };
    }, success);
  }

  async function createTunnel(event: React.FormEvent) {
    event.preventDefault();
    if (createForm.reason.trim().length < 4) { setError("Reason of at least 4 characters is required."); return; }
    const ok = await post({
      action: "create",
      tunnelName: createForm.tunnelName.trim(),
      tunnelId: createForm.tunnelId.trim(),
      tokenEnvVar: createForm.tokenEnvVar,
      fallbackMode: createForm.fallbackMode,
      ...(createForm.fallbackOriginUrl.trim() ? { fallbackOriginUrl: createForm.fallbackOriginUrl.trim() } : {}),
      reason: createForm.reason.trim(),
    }, "create", "Tunnel record created (token stored as hash only).");
    if (ok) setCreateForm({ tunnelName: "", tunnelId: "", tokenEnvVar: "main", fallbackMode: "service_unavailable", fallbackOriginUrl: "", reason: "" });
  }

  async function createRoute(event: React.FormEvent) {
    event.preventDefault();
    if (routeForm.reason.trim().length < 4) { setError("Reason of at least 4 characters is required."); return; }
    const ok = await post({
      action: "create_route",
      ...(routeForm.tunnelRowId ? { tunnelRowId: routeForm.tunnelRowId } : {}),
      ...(routeForm.orgId.trim() ? { orgId: routeForm.orgId.trim() } : {}),
      hostname: routeForm.hostname.trim(),
      originService: routeForm.originService.trim(),
      originTargetType: routeForm.originTargetType,
      originTargetId: routeForm.originTargetId.trim() || null,
      allowCustomHostname: routeForm.allowCustomHostname,
      reason: routeForm.reason.trim(),
    }, "create-route", "Tunnel route saved (allowlist/SSRF validated).");
    if (ok) setRouteForm({ ...routeForm, hostname: "", originService: "", reason: "" });
  }

  async function rotateToken(tunnelRowId: string) {
    const reason = window.prompt("Break-glass reason to rotate tunnel token (audited, elevated + MFA/dual approval required)");
    if (!reason || reason.trim().length < 4) return;
    const breakGlassRequestId = window.prompt("Approved break-glass request ID");
    if (!breakGlassRequestId) return;
    await post({ action: "rotate_token", tunnelRowId, reason: reason.trim(), breakGlassRequestId: breakGlassRequestId.trim() }, `rotate:${tunnelRowId}`, "Tunnel token rotated (hash updated; plaintext never stored).");
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="usage-grid">
        <div className="usage-card"><div className="usage-card-head"><span>Tunnels</span><b>{text(summary.total, "0")}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Active</span><b>{text(summary.active, "0")}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Degraded/down</span><b>{Number(summary.degraded ?? 0) + Number(summary.down ?? 0)}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Routes</span><b>{text(summary.totalRoutes, "0")}</b></div></div>
      </div>
      <section className="glass-card">
        <h3>Environment status (presence only)</h3>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {envPresence.map((item) => (
            <span key={item.name} className={`badge ${item.configured ? "success" : "warn"}`}>{item.name}: {item.configured ? "Configured ✅" : "Not configured ❌"}</span>
          ))}
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>Tunnel tokens are read from .env, stored only as SHA-256 hashes and never returned to the browser.</p>
      </section>
      <section className="glass-card">
        <h3>Tunnels</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 980 }}>
            <thead><tr><th>Name / ID</th><th>Status</th><th>Routes</th><th>Fallback</th><th>Token</th><th>Last check</th><th>Actions</th></tr></thead>
            <tbody>
              {tunnels.map((tunnel) => {
                const id = String(tunnel.id);
                return (
                  <tr key={id}>
                    <td><div className="cell-main">{text(tunnel.tunnelName ?? tunnel.tunnel_name)}</div><div className="cell-sub mono">{text(tunnel.tunnelId ?? tunnel.tunnel_id)}</div></td>
                    <td><span className={`badge ${tunnel.status === "active" ? "success" : tunnel.status === "down" ? "danger" : "warn"}`}>{text(tunnel.status)}</span></td>
                    <td>{text(tunnel.routeCount, "0")}</td>
                    <td>{text(tunnel.fallbackMode ?? tunnel.fallback_mode)}</td>
                    <td><span className={`badge ${tunnel.tokenPresent ? "success" : "danger"}`}>{tunnel.tokenPresent ? "hash stored ✅" : "missing ❌"}</span></td>
                    <td className="mono" style={{ fontSize: 11 }}>{text(tunnel.lastHealthCheckAt, "never")}</td>
                    <td>
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `test:${id}`} onClick={() => post({ action: "test", tunnelRowId: id, reason: "manual tunnel test" }, `test:${id}`, "Tunnel test completed.")}>Test tunnel</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `reconnect:${id}`} onClick={() => { const reason = window.prompt("Reason to reconnect tunnel (audited)"); if (reason && reason.trim().length >= 4) void post({ action: "reconnect", tunnelRowId: id, reason: reason.trim() }, `reconnect:${id}`, "Reconnect attempted."); }}>Reconnect</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `rotate:${id}`} onClick={() => rotateToken(id)}>Rotate token</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {tunnels.length === 0 && <tr><td colSpan={7} className="muted">No tunnels configured. Add CLOUDFLARE_TUNNEL_TOKEN_MAIN in .env and create a tunnel record.</td></tr>}
            </tbody>
          </table>
        </div>
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy === "bulk"} onClick={() => { const reason = window.prompt("Reason to bulk provision routes for untunneled subdomains (audited)"); if (reason && reason.trim().length >= 4) void post({ action: "bulk_provision", reason: reason.trim() }, "bulk", "Bulk provision completed."); }}>Bulk provision routes</button>
        </div>
      </section>
      <form onSubmit={createTunnel} className="glass-card" style={{ display: "grid", gap: 12 }}>
        <h3>Create tunnel record</h3>
        <div className="form-grid">
          <div className="field"><label htmlFor="t-name">Tunnel name</label><input id="t-name" className="input" value={createForm.tunnelName} onChange={(e) => setCreateForm({ ...createForm, tunnelName: e.target.value })} required /></div>
          <div className="field"><label htmlFor="t-id">Cloudflare tunnel ID</label><input id="t-id" className="input" value={createForm.tunnelId} onChange={(e) => setCreateForm({ ...createForm, tunnelId: e.target.value })} placeholder="uuid from cloudflared tunnel create" required /></div>
          <div className="field"><label htmlFor="t-env">Token env source</label><select id="t-env" className="select" value={createForm.tokenEnvVar} onChange={(e) => setCreateForm({ ...createForm, tokenEnvVar: e.target.value })}><option value="main">CLOUDFLARE_TUNNEL_TOKEN_MAIN</option><option value="backup">CLOUDFLARE_TUNNEL_TOKEN_BACKUP</option></select></div>
          <div className="field"><label htmlFor="t-fallback">Fallback mode</label><select id="t-fallback" className="select" value={createForm.fallbackMode} onChange={(e) => setCreateForm({ ...createForm, fallbackMode: e.target.value })}><option value="service_unavailable">service_unavailable</option><option value="direct_origin_with_warning">direct_origin_with_warning</option></select></div>
          <div className="field"><label htmlFor="t-fb-url">Fallback origin URL (optional)</label><input id="t-fb-url" className="input" value={createForm.fallbackOriginUrl} onChange={(e) => setCreateForm({ ...createForm, fallbackOriginUrl: e.target.value })} /></div>
          <div className="field"><label htmlFor="t-reason">Reason (audited)</label><input id="t-reason" className="input" value={createForm.reason} onChange={(e) => setCreateForm({ ...createForm, reason: e.target.value })} required /></div>
        </div>
        <div><button type="submit" className="btn btn-primary" disabled={busy === "create"}>Create tunnel</button></div>
      </form>
      <section className="glass-card">
        <h3>Routes</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Hostname</th><th>Origin</th><th>Type</th><th>Org</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {routes.map((route) => (
                <tr key={String(route.id)}>
                  <td className="mono">{text(route.hostname)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(route.originService ?? route.origin_service)}</td>
                  <td>{text(route.originTargetType ?? route.origin_target_type)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(route.orgId ?? route.org_id, "-")}</td>
                  <td><span className={`badge ${route.status === "active" ? "success" : "warn"}`}>{text(route.status)}</span></td>
                  <td><button type="button" className="btn btn-ghost btn-sm" onClick={() => { const reason = window.prompt("Reason to delete route (audited)"); if (reason && reason.trim().length >= 4) void post({ action: "delete_route", routeId: String(route.id), reason: reason.trim() }, `del:${String(route.id)}`, "Route deleted."); }}>Delete</button></td>
                </tr>
              ))}
              {routes.length === 0 && <tr><td colSpan={6} className="muted">No tunnel routes.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>DNS CNAME records: {dnsRecords.length} · origin must match the registered server/platform allowlist; external origins are rejected.</p>
      </section>
      <form onSubmit={createRoute} className="glass-card" style={{ display: "grid", gap: 12 }}>
        <h3>Create route</h3>
        <div className="form-grid">
          <div className="field"><label htmlFor="r-tunnel">Tunnel</label><select id="r-tunnel" className="select" value={routeForm.tunnelRowId} onChange={(e) => setRouteForm({ ...routeForm, tunnelRowId: e.target.value })}>{tunnels.map((t) => <option key={String(t.id)} value={String(t.id)}>{text(t.tunnelName ?? t.tunnel_name)}</option>)}</select></div>
          <div className="field"><label htmlFor="r-org">Org ID (optional)</label><input id="r-org" className="input" value={routeForm.orgId} onChange={(e) => setRouteForm({ ...routeForm, orgId: e.target.value })} /></div>
          <div className="field"><label htmlFor="r-host">Hostname</label><input id="r-host" className="input" value={routeForm.hostname} onChange={(e) => setRouteForm({ ...routeForm, hostname: e.target.value })} placeholder="name.abhibhideveloper.tech" required /></div>
          <div className="field"><label htmlFor="r-origin">Origin service (allowlisted)</label><input id="r-origin" className="input" value={routeForm.originService} onChange={(e) => setRouteForm({ ...routeForm, originService: e.target.value })} placeholder="http://localhost:3000 or registered server URL" required /></div>
          <div className="field"><label htmlFor="r-type">Origin type</label><select id="r-type" className="select" value={routeForm.originTargetType} onChange={(e) => setRouteForm({ ...routeForm, originTargetType: e.target.value })}><option value="self_hosted_server">self_hosted_server</option><option value="remote_vm_sandbox">remote_vm_sandbox</option></select></div>
          <div className="field"><label htmlFor="r-target">Origin target ID</label><input id="r-target" className="input" value={routeForm.originTargetId} onChange={(e) => setRouteForm({ ...routeForm, originTargetId: e.target.value })} /></div>
          <div className="field"><label htmlFor="r-reason">Reason (audited)</label><input id="r-reason" className="input" value={routeForm.reason} onChange={(e) => setRouteForm({ ...routeForm, reason: e.target.value })} required /></div>
        </div>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={routeForm.allowCustomHostname} onChange={(e) => setRouteForm({ ...routeForm, allowCustomHostname: e.target.checked })} /> Allow custom (non-abhibhideveloper.tech) hostname</label>
        <div><button type="submit" className="btn btn-primary" disabled={busy === "create-route"}>Create route</button></div>
      </form>
    </div>
  );
}
