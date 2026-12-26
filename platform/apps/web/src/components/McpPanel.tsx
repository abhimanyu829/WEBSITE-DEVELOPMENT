"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, KeyRound, Loader2, Plus, Server, Trash2, TriangleAlert } from "lucide-react";
import type { McpApiKeyRow, McpConnectionRow, McpToolAuditRow } from "@getlayers/shared";
import { formatRelativeTime } from "@getlayers/ui";
import { CopyButton } from "./CopyButton";

type PublicKey = Pick<McpApiKeyRow, "id" | "label" | "key_prefix" | "last_used_at" | "revoked_at" | "created_at">;
type PublicConnection = Pick<McpConnectionRow, "id" | "server_url" | "server_label" | "auth_type" | "is_active" | "created_at">;
type PublicAudit = Pick<McpToolAuditRow, "id" | "tool_name" | "input_summary" | "output_summary" | "latency_ms" | "status" | "created_at">;

export function McpPanel({
  initialKeys,
  initialConnections,
  initialAudit,
  mcpUrl,
  hasAccess,
}: {
  initialKeys: PublicKey[];
  initialConnections: PublicConnection[];
  initialAudit: PublicAudit[];
  mcpUrl: string;
  hasAccess: boolean;
}) {
  const router = useRouter();
  const [keys, setKeys] = useState(initialKeys);
  const [connections, setConnections] = useState(initialConnections);
  const [audit] = useState(initialAudit);
  const [label, setLabel] = useState("Claude Desktop");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [serverUrl, setServerUrl] = useState("");
  const [serverLabel, setServerLabel] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeKeys = keys.filter((key) => !key.revoked_at);

  async function createKey(event: React.FormEvent) {
    event.preventDefault();
    setBusy("key");
    setError(null);
    setNotice(null);
    setNewKey(null);
    try {
      const response = await fetch("/api/mcp/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not create an MCP key.");
        setBusy(null);
        return;
      }
      setNewKey(json.data.key);
      setKeys((prev) => [json.data.record, ...prev]);
      setNotice("MCP key created. Copy it now — it will not be shown again.");
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while creating the key.");
      setBusy(null);
    }
  }

  async function revokeKey(id: string, keyLabel: string) {
    if (!window.confirm(`Revoke “${keyLabel}”? Any agent using it will be rejected on its next call.`)) return;
    setBusy(`revoke:${id}`);
    setError(null);
    try {
      const response = await fetch(`/api/mcp/keys/${id}`, { method: "DELETE" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not revoke the key.");
        setBusy(null);
        return;
      }
      setKeys((prev) => prev.map((key) => (key.id === id ? { ...key, revoked_at: new Date().toISOString() } : key)));
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while revoking the key.");
      setBusy(null);
    }
  }

  async function addConnection(event: React.FormEvent) {
    event.preventDefault();
    setBusy("connection");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/mcp/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverUrl, serverLabel }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not register the MCP server.");
        setBusy(null);
        return;
      }
      setConnections((prev) => [json.data.connection, ...prev]);
      setServerUrl("");
      setServerLabel("");
      setNotice("External MCP server registered.");
      setBusy(null);
    } catch {
      setError("Network error while registering the MCP server.");
      setBusy(null);
    }
  }

  async function removeConnection(id: string) {
    if (!window.confirm("Remove this MCP server connection?")) return;
    setBusy(`conn:${id}`);
    try {
      const response = await fetch(`/api/mcp/connections/${id}`, { method: "DELETE" });
      if (!response.ok) {
        const json = await response.json().catch(() => ({}));
        setError(json?.error?.message ?? "Could not remove the connection.");
        setBusy(null);
        return;
      }
      setConnections((prev) => prev.filter((item) => item.id !== id));
      setBusy(null);
    } catch {
      setError("Network error while removing the connection.");
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      {!hasAccess && (
        <div className="alert info">
          <TriangleAlert size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
          <span>
            MCP access is not included in your current plan. Upgrade to Pro or Full Stack on the{" "}
            <Link href="/dashboard/billing" style={{ textDecoration: "underline" }}>billing page</Link> to create keys and call tools.
          </span>
        </div>
      )}

      <section className="glass-card">
        <div style={{ display: "flex", justifyContent: "space-between", gap: 14, flexWrap: "wrap", alignItems: "flex-start" }}>
          <div>
            <h3 style={{ marginBottom: 6 }}>Server endpoint</h3>
            <p>Point your MCP client at this Streamable HTTP endpoint. Every tool call is authenticated with a workspace key below.</p>
          </div>
          <CopyButton text={mcpUrl} label="Copy server URL" />
        </div>
        <div className="code-block" style={{ marginTop: 14, marginBottom: 0 }}>
          <pre>{mcpUrl}</pre>
        </div>
        <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>
          Production default: <code>https://mcp.abhibhideveloper.tech/mcp</code>. For local dev set <code>MCP_PUBLIC_URL=http://localhost:3001/mcp</code> and run <code>pnpm dev:mcp</code>.
        </p>
      </section>

      <div className="two-col">
        <section className="glass-card">
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <KeyRound size={17} />
            <h3 style={{ margin: 0 }}>API keys</h3>
          </div>
          <p>Create a key per agent or teammate so you can revoke access independently. Keys are stored only as SHA-256 hashes.</p>
          <form onSubmit={createKey} style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
            <input className="input" style={{ flex: "1 1 180px" }} value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Key label (e.g. Claude Desktop)" maxLength={60} aria-label="Key label" />
            <button type="submit" className="btn btn-primary btn-sm" style={{ height: 44 }} disabled={busy === "key" || label.trim().length < 2}>
              {busy === "key" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
              Create key
            </button>
          </form>

          {newKey && (
            <div style={{ marginTop: 16, padding: 14, borderRadius: 16, border: "1px solid rgba(126,226,168,.3)", background: "rgba(80,220,140,.07)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 8 }}>
                <strong style={{ fontSize: 12.5, color: "#bdf5d2" }}>Copy your key now — shown once</strong>
                <CopyButton text={newKey} label="Copy key" />
              </div>
              <code className="mono" style={{ display: "block", fontSize: 12, wordBreak: "break-all", color: "#f0fff6" }}>{newKey}</code>
            </div>
          )}

          <div style={{ marginTop: 18 }}>
            {keys.length === 0 ? (
              <p className="faint" style={{ fontSize: 13 }}>No keys created yet.</p>
            ) : (
              keys.map((key) => (
                <div key={key.id} className="list-row">
                  <div style={{ minWidth: 0 }}>
                    <div className="primary">{key.label}</div>
                    <div className="faint mono" style={{ fontSize: 11 }}>{key.key_prefix}••••••••</div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flex: "0 0 auto" }}>
                    {key.revoked_at ? (
                      <span className="badge danger">Revoked</span>
                    ) : (
                      <>
                        <span className="badge success">Active</span>
                        <button type="button" className="btn btn-danger btn-sm" onClick={() => revokeKey(key.id, key.label)} disabled={busy === `revoke:${key.id}`}>
                          {busy === `revoke:${key.id}` ? <Loader2 size={12} className="spin" /> : <Trash2 size={12} />}
                          Revoke
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="glass-card">
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <Server size={17} />
            <h3 style={{ margin: 0 }}>External MCP servers</h3>
          </div>
          <p>Register MCP servers your workspace wants to use with the Studio (for example GitHub, Linear or an internal tool gateway).</p>
          <form onSubmit={addConnection} className="form-grid" style={{ marginTop: 16 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="mcp-url">Server URL</label>
                <input id="mcp-url" className="input" value={serverUrl} onChange={(event) => setServerUrl(event.target.value)} placeholder="https://mcp.example.com/mcp" />
              </div>
              <div className="field">
                <label htmlFor="mcp-label">Label</label>
                <input id="mcp-label" className="input" value={serverLabel} onChange={(event) => setServerLabel(event.target.value)} placeholder="Linear" maxLength={60} />
              </div>
            </div>
            <div>
              <button type="submit" className="btn btn-ghost btn-sm" disabled={busy === "connection" || !serverUrl.trim() || serverLabel.trim().length < 2}>
                {busy === "connection" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
                Register server
              </button>
            </div>
          </form>
          <div style={{ marginTop: 12 }}>
            {connections.length === 0 ? (
              <p className="faint" style={{ fontSize: 13 }}>No external servers registered.</p>
            ) : (
              connections.map((connection) => (
                <div key={connection.id} className="list-row">
                  <div style={{ minWidth: 0 }}>
                    <div className="primary">{connection.server_label}</div>
                    <div className="secondary" style={{ textAlign: "left" }}>{connection.server_url}</div>
                  </div>
                  <button type="button" className="btn btn-danger btn-icon" onClick={() => removeConnection(connection.id)} disabled={busy === `conn:${connection.id}`} aria-label={`Remove ${connection.server_label}`}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
          <p className="faint" style={{ fontSize: 12, marginTop: 14 }}>
            Only HTTPS endpoints are accepted (HTTP is allowed for localhost). OAuth credential vaulting for external servers is the next integration step; the registry stores no plaintext secrets.
          </p>
        </section>
      </div>

      <section className="glass-card">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Activity size={17} />
            <h3 style={{ margin: 0 }}>Recent MCP calls</h3>
          </div>
          <span className="badge">{activeKeys.length} active key{activeKeys.length === 1 ? "" : "s"}</span>
        </div>
        {audit.length === 0 ? (
          <div className="empty-state" style={{ padding: "34px 20px" }}>
            <h3 style={{ fontSize: 18 }}>No MCP calls yet.</h3>
            <p>Create a key above, connect your agent, then call <code>abhihideveloper_start</code>. Every tool call will appear here with latency and outcome.</p>
          </div>
        ) : (
          <div className="table-wrap" style={{ border: 0 }}>
            <table className="data-table" style={{ minWidth: 720 }}>
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>Status</th>
                  <th>Latency</th>
                  <th>Input</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((row) => (
                  <tr key={row.id}>
                    <td className="mono" style={{ fontSize: 12, color: "#dfe6ff" }}>{row.tool_name}</td>
                    <td>
                      <span className={`badge ${row.status === "ok" ? "success" : row.status === "denied" ? "danger" : "warn"}`}>{row.status}</span>
                    </td>
                    <td>{row.latency_ms} ms</td>
                    <td className="mono" style={{ fontSize: 11, maxWidth: 300, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.input_summary}</td>
                    <td>{formatRelativeTime(row.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
