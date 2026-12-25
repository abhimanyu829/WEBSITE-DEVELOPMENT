"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminMcpRegistry({ registry: initialRegistry, customServers: initialServers }: {
  registry: Array<Record<string, unknown>>;
  customServers: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [registry, setRegistry] = useState(initialRegistry);
  const [servers, setServers] = useState(initialServers);
  const [form, setForm] = useState({ key: "", name: "", serverUrl: "", transport: "streamable_http", authType: "bearer", tools: "", reason: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    const result = await apiRequest<{ registry: Array<Record<string, unknown>>; customServers: Array<Record<string, unknown>> }>("/api/admin/connectors/mcp");
    if (result.ok && result.data) {
      if (result.data.registry) setRegistry(result.data.registry);
      if (result.data.customServers) setServers(result.data.customServers);
    }
  }

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy("create");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/connectors/mcp", {
      method: "POST",
      body: {
        key: form.key.trim(),
        name: form.name.trim(),
        serverUrl: form.serverUrl.trim(),
        transport: form.transport.trim(),
        authType: form.authType.trim(),
        tools: form.tools.split(",").map((value) => value.trim()).filter(Boolean),
        reason: form.reason.trim(),
      },
    });
    if (!result.ok) setError(result.error ?? "Could not create the custom MCP server.");
    else {
      setNotice(`Custom MCP server ${form.key.trim()} created (status coming_soon; external network calls fail closed until configured).`);
      setForm({ ...form, key: "", name: "", serverUrl: "", tools: "", reason: "" });
      await refresh();
      router.refresh();
    }
    setBusy(null);
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card">
        <h3>MCP registry</h3>
        <p>Build-time chat MCP connectors. Registry entries are listed as <strong>coming soon</strong> unless a verified external MCP server configuration is present; live network connections fail closed.</p>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 700 }}>
            <thead><tr><th>Server key</th><th>Name</th><th>Description</th><th>Status</th></tr></thead>
            <tbody>
              {registry.map((row) => (
                <tr key={String(row.server_key ?? row.id)}>
                  <td className="mono">{text(row.server_key)}</td>
                  <td>{text(row.name)}</td>
                  <td className="faint">{text(row.description)}</td>
                  <td><span className={`badge ${row.status === "available" ? "success" : "warn"}`}>{row.status === "available" ? "available" : "coming soon"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="glass-card">
        <h3><Plus size={15} style={{ verticalAlign: "-2px" }} /> Register custom MCP server</h3>
        <form onSubmit={create} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field"><label htmlFor="mc-key">Key</label><input id="mc-key" className="input mono" value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })} /></div>
            <div className="field"><label htmlFor="mc-name">Name</label><input id="mc-name" className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div>
            <div className="field"><label htmlFor="mc-url">Server URL</label><input id="mc-url" className="input mono" value={form.serverUrl} onChange={(event) => setForm({ ...form, serverUrl: event.target.value })} placeholder="https://mcp.example.com/mcp" /></div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="mc-transport">Transport</label><input id="mc-transport" className="input mono" value={form.transport} onChange={(event) => setForm({ ...form, transport: event.target.value })} /></div>
            <div className="field"><label htmlFor="mc-auth">Auth type</label><input id="mc-auth" className="input mono" value={form.authType} onChange={(event) => setForm({ ...form, authType: event.target.value })} /></div>
            <div className="field"><label htmlFor="mc-tools">Tools allowlist (comma)</label><input id="mc-tools" className="input mono" value={form.tools} onChange={(event) => setForm({ ...form, tools: event.target.value })} /></div>
            <div className="field"><label htmlFor="mc-why">Reason (audited)</label><input id="mc-why" className="input" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></div>
          </div>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || !form.key.trim() || !form.name.trim() || !form.serverUrl.trim() || form.reason.trim().length < 4}>{busy === "create" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create custom MCP server</button></div>
        </form>
      </section>
      <section className="glass-card">
        <h3>Workspace custom MCP servers</h3>
        {servers.length === 0 ? <p className="muted">No custom MCP servers defined.</p> : servers.map((server) => (
          <div key={String(server.id ?? server.key)} className="list-row">
            <div>
              <div className="primary">{text(server.name)} <span className="mono faint">{text(server.server_key ?? server.key)}</span> <span className={`badge ${server.status === "available" ? "success" : "warn"}`}>{text(server.status)}</span></div>
              <div className="secondary mono" style={{ fontSize: 11 }}>{text(server.server_url ?? server.serverUrl)} · transport: {text(server.transport)}</div>
            </div>
            <span className="faint">{text(server.created_at)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
