"use client";

import { useCallback, useEffect, useState } from "react";
import { Cable, Loader2, PlugZap, Sparkles } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface ProviderRow { key: string; name: string; status: string; actions: string[]; category: string }
interface ConnectionRow { id: string; providerKey?: unknown; provider_key?: unknown; status?: unknown; externalAccountId?: unknown; external_account_id?: unknown; externalEmail?: unknown; external_email?: unknown }
interface GrantView {
  connectorGrants: Array<Record<string, unknown>>;
  mcpGrants: Array<Record<string, unknown>>;
  skills: Array<{ id: string; key: string; name: string; version: string; description: string; status: string; tier: string; permissions: unknown; enabled: boolean }>;
  mcpConnections: Array<{ id: string; serverLabel: string; serverUrl: string; isActive: boolean; grantStatus: string }>;
}

export function StudioGrantsPanel({ sessionId, initial, featureFlags, initialTab = "connectors" }: { sessionId: string; initial: GrantView; featureFlags: { connectors: boolean; mcp: boolean; skills: boolean }; initialTab?: "connectors" | "mcp" | "skills" }) {
  const allowedTabs = { connectors: featureFlags.connectors, mcp: featureFlags.mcp, skills: featureFlags.skills };
  const resolvedInitialTab = allowedTabs[initialTab] ? initialTab : allowedTabs.connectors ? "connectors" : allowedTabs.mcp ? "mcp" : allowedTabs.skills ? "skills" : "connectors";
  const [tab, setTab] = useState<"connectors" | "mcp" | "skills">(resolvedInitialTab);
  const [grants, setGrants] = useState<GrantView>(initial);
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [connections, setConnections] = useState<ConnectionRow[]>([]);
  const [connectionId, setConnectionId] = useState("");
  const [capabilities, setCapabilities] = useState("all");
  const [mcpTarget, setMcpTarget] = useState(initial.mcpConnections[0]?.id ?? "");
  const [mcpScopes, setMcpScopes] = useState("tools:list, tools:call");
  const [requestForm, setRequestForm] = useState({ key: "", name: "", description: "", instructions: "", permissions: "files.read, files.write" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [grantResult, connectorResult] = await Promise.all([
      apiRequest<GrantView>(`/api/editor/sessions/${sessionId}/grants`),
      apiRequest<{ providers: ProviderRow[]; connections: ConnectionRow[] }>("/api/connectors"),
    ]);
    if (grantResult.ok && grantResult.data) setGrants(grantResult.data);
    if (connectorResult.ok && connectorResult.data) {
      setProviders(connectorResult.data.providers ?? []);
      const conns = (connectorResult.data.connections ?? []).filter((c) => String(c.status ?? "connected") === "connected");
      setConnections(conns);
      setConnectionId((prev) => prev || (conns[0] ? String(conns[0].id) : ""));
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function call(key: string, body: Record<string, unknown>, success: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ result?: GrantView }>(`/api/editor/sessions/${sessionId}/grants`, { method: "POST", body });
    if (!result.ok) setError(result.error ?? "Grant operation failed.");
    else {
      if (result.data?.result) setGrants(result.data.result);
      setNotice(success);
      await load();
    }
    setBusy(null);
  }

  async function grantConnector() {
    const connection = connections.find((c) => String(c.id) === connectionId);
    if (!connection) return;
    const providerKey = String(connection.providerKey ?? connection.provider_key ?? "");
    const provider = providers.find((p) => p.key === providerKey);
    const caps = capabilities.trim() === "all" || capabilities.trim() === "" ? (provider?.actions ?? []) : capabilities.split(",").map((value) => value.trim()).filter(Boolean);
    await call("grant-connector", { action: "grant_connector", connectionId, providerKey, capabilities: caps }, `Granted ${caps.length} ${providerKey} capability(ies) to this session. The grant expires with the session and can be revoked at any time.`);
  }

  async function grantMcp() {
    const scopes = mcpScopes.split(",").map((value) => value.trim()).filter(Boolean);
    await call("grant-mcp", { action: "grant_mcp", mcpConnectionId: mcpTarget, approvedScopes: scopes }, "Granted MCP server access to this session.");
  }

  async function requestSkill(event: React.FormEvent) {
    event.preventDefault();
    setBusy("skill-request");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ skill: { key: string; status: string } }>("/api/editor/skills/request", {
      method: "POST",
      body: {
        key: requestForm.key.trim().toLowerCase(),
        name: requestForm.name.trim(),
        description: requestForm.description.trim(),
        instructions: requestForm.instructions.trim(),
        permissions: requestForm.permissions.split(",").map((value) => value.trim()).filter(Boolean),
      },
    });
    if (!result.ok) setError(result.error ?? "Could not request skill approval.");
    else {
      setNotice(`Skill ${result.data?.skill.key} submitted for administrator approval.`);
      setRequestForm({ key: "", name: "", description: "", instructions: "", permissions: "files.read, files.write" });
      await load();
    }
    setBusy(null);
  }

  const tabs = [
    { key: "connectors" as const, label: "Connectors", enabled: featureFlags.connectors },
    { key: "mcp" as const, label: "MCP", enabled: featureFlags.mcp },
    { key: "skills" as const, label: "Skills", enabled: featureFlags.skills },
  ];

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {tabs.map((item) => (
          <button key={item.key} type="button" className={`btn btn-sm ${tab === item.key ? "btn-primary" : "btn-ghost"}`} onClick={() => setTab(item.key)} disabled={!item.enabled}>
            {item.label}{!item.enabled ? " (restricted)" : ""}
          </button>
        ))}
      </div>

      {tab === "connectors" && (
        <>
          <section className="glass-card">
            <h3><Cable size={15} style={{ verticalAlign: "-2px" }} /> Grant a connector to this session</h3>
            <p>Account-level connections are not automatically available to the agent. Grant only the capabilities needed for this task; grants expire with the session.</p>
            {connections.length === 0 ? (
              <p className="muted">No connected accounts found. <a href="/dashboard/integrations" style={{ textDecoration: "underline" }}>Connect a provider</a> first.</p>
            ) : (
              <div className="form-grid" style={{ marginTop: 12 }}>
                <div className="field">
                  <label htmlFor="sg-connection">Connection</label>
                  <select id="sg-connection" className="select" value={connectionId} onChange={(event) => setConnectionId(event.target.value)}>
                    {connections.map((connection) => {
                      const key = String(connection.providerKey ?? connection.provider_key ?? "");
                      return <option key={String(connection.id)} value={String(connection.id)}>{key} - {text(connection.externalEmail ?? connection.external_email ?? connection.externalAccountId ?? connection.external_account_id, String(connection.id).slice(0, 8))}</option>;
                    })}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="sg-capabilities">Capabilities</label>
                  <input id="sg-capabilities" className="input monospace" value={capabilities} onChange={(event) => setCapabilities(event.target.value)} placeholder="all or comma-separated actions" />
                  <span className="hint">Use &quot;all&quot; for the provider&apos;s documented actions, or list specific actions (e.g. list_projects).</span>
                </div>
                <div><button type="button" className="btn btn-primary btn-sm" disabled={busy !== null || !connectionId} onClick={() => void grantConnector()}>{busy === "grant-connector" ? <Loader2 size={14} className="spin" /> : <PlugZap size={14} />} Grant for session</button></div>
              </div>
            )}
          </section>
          <section className="glass-card">
            <h3>Session connector grants</h3>
            {grants.connectorGrants.length === 0 ? <p className="muted">No connector grants for this session.</p> : grants.connectorGrants.map((grant) => (
              <div key={String(grant.id)} className="list-row">
                <div>
                  <div className="primary">{text(grant.provider_key)} <span className={`badge ${grant.active ? "success" : ""}`}>{grant.active ? "active" : "expired or revoked"}</span></div>
                  <div className="secondary">Capabilities: {Array.isArray(grant.approved_capabilities) ? (grant.approved_capabilities as unknown[]).join(", ") : "-"}</div>
                  <div className="faint" style={{ fontSize: 11 }}>Expires {text(grant.expires_at)}</div>
                </div>
                {grant.active === true && <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void call(`revoke:${String(grant.id)}`, { action: "revoke_connector", grantId: String(grant.id) }, "Connector grant revoked.")}>Revoke</button>}
              </div>
            ))}
          </section>
          <section className="glass-card">
            <h3>Connector catalog</h3>
            <div className="three-col" style={{ marginTop: 10 }}>
              {providers.map((provider) => (
                <div key={provider.key} className="quick-tile" style={{ cursor: "default", display: "grid", gap: 4 }}>
                  <strong style={{ fontSize: 12.5 }}>{provider.name} <span className={`badge ${provider.status === "active" ? "success" : "warn"}`}>{provider.status === "active" ? "Active" : "Coming soon"}</span></strong>
                  <span className="faint" style={{ fontSize: 11 }}>{provider.category}</span>
                  <span className="faint" style={{ fontSize: 11 }}>{provider.actions.slice(0, 4).join(", ") || "No documented operations"}</span>
                  {provider.status !== "active" && <span className="badge warn">Not connectable until a real adapter ships</span>}
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {tab === "mcp" && (
        <>
          <section className="glass-card">
            <h3>MCP servers</h3>
            <p>MCP tools are available to the agent only for this session after an explicit grant. Tokens are never passed through to the agent or browser.</p>
            <div className="form-grid" style={{ marginTop: 12 }}>
              <div className="field">
                <label htmlFor="sg-mcp">Connected MCP server</label>
                <select id="sg-mcp" className="select" value={mcpTarget} onChange={(event) => setMcpTarget(event.target.value)}>
                  <option value="">Select a server</option>
                  {grants.mcpConnections.map((conn) => <option key={conn.id} value={conn.id}>{conn.serverLabel} ({conn.serverUrl}) - {conn.grantStatus}</option>)}
                </select>
              </div>
              <div className="field"><label htmlFor="sg-scopes">Approved scopes</label><input id="sg-scopes" className="input mono" value={mcpScopes} onChange={(event) => setMcpScopes(event.target.value)} /></div>
              <div><button type="button" className="btn btn-primary btn-sm" disabled={busy !== null || !mcpTarget} onClick={() => void grantMcp()}>{busy === "grant-mcp" ? <Loader2 size={14} className="spin" /> : <PlugZap size={14} />} Grant MCP access</button></div>
            </div>
            {grants.mcpConnections.length === 0 && <p className="muted" style={{ marginTop: 10 }}>No MCP servers connected. Add one from Dashboard → MCP.</p>}
          </section>
          <section className="glass-card">
            <h3>Session MCP grants</h3>
            {grants.mcpGrants.length === 0 ? <p className="muted">No MCP grants for this session.</p> : grants.mcpGrants.map((grant) => (
              <div key={String(grant.id)} className="list-row">
                <div>
                  <div className="primary">Server {text(grant.mcp_connection_id).slice(0, 12)}... <span className={`badge ${grant.active ? "success" : ""}`}>{grant.active ? "active" : "expired or revoked"}</span></div>
                  <div className="secondary">Scopes: {Array.isArray(grant.approved_scopes) ? (grant.approved_scopes as unknown[]).join(", ") : "-"}</div>
                  <div className="faint" style={{ fontSize: 11 }}>Expires {text(grant.expires_at)}</div>
                </div>
                {grant.active === true && <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void call(`revoke-mcp:${String(grant.id)}`, { action: "revoke_mcp", grantId: String(grant.id) }, "MCP grant revoked.")}>Revoke</button>}
              </div>
            ))}
          </section>
        </>
      )}

      {tab === "skills" && (
        <>
          <section className="glass-card">
            <h3><Sparkles size={15} style={{ verticalAlign: "-2px" }} /> Skills</h3>
            <p>Built-in and administrator-approved skills only. Skills have versioned manifests with integrity hashes; pending skills are never executable.</p>
            <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
              {grants.skills.map((skill) => (
                <div key={skill.id} className="list-row">
                  <div>
                    <div className="primary">{skill.name} <span className="mono faint" style={{ fontSize: 11 }}>v{skill.version}</span> <span className={`badge ${skill.status === "approved" || skill.status === "built_in" ? "success" : skill.status === "pending" ? "warn" : "danger"}`}>{skill.status}</span></div>
                    <div className="secondary">{skill.description}</div>
                    <div className="faint" style={{ fontSize: 11 }}>Permissions: {Array.isArray(skill.permissions) ? (skill.permissions as unknown[]).join(", ") : "-"}</div>
                  </div>
                  {["built_in", "approved"].includes(skill.status) && (
                    <button type="button" className={`btn btn-sm ${skill.enabled ? "btn-ghost" : "btn-soft"}`} disabled={busy !== null} onClick={() => void call(`skill:${skill.id}`, { action: "set_skill", skillId: skill.id, enabled: !skill.enabled }, `${skill.name} ${skill.enabled ? "disabled" : "enabled"} for this session.`)}>
                      {busy === `skill:${skill.id}` ? <Loader2 size={13} className="spin" /> : null} {skill.enabled ? "Disable" : "Enable"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
          <section className="glass-card">
            <h3>Request admin approval for a new skill</h3>
            <form onSubmit={requestSkill} className="form-grid" style={{ marginTop: 10 }}>
              <div className="form-row">
                <div className="field"><label htmlFor="sr-key">Key</label><input id="sr-key" className="input mono" value={requestForm.key} onChange={(event) => setRequestForm({ ...requestForm, key: event.target.value })} placeholder="custom-skill" maxLength={60} /></div>
                <div className="field"><label htmlFor="sr-name">Name</label><input id="sr-name" className="input" value={requestForm.name} onChange={(event) => setRequestForm({ ...requestForm, name: event.target.value })} maxLength={120} /></div>
              </div>
              <div className="field"><label htmlFor="sr-desc">Description</label><input id="sr-desc" className="input" value={requestForm.description} onChange={(event) => setRequestForm({ ...requestForm, description: event.target.value })} maxLength={500} /></div>
              <div className="field"><label htmlFor="sr-inst">Instructions (untrusted content; reviewed by admin)</label><textarea id="sr-inst" className="textarea" rows={3} value={requestForm.instructions} onChange={(event) => setRequestForm({ ...requestForm, instructions: event.target.value })} maxLength={8000} /></div>
              <div className="field"><label htmlFor="sr-perms">Permissions (comma separated)</label><input id="sr-perms" className="input mono" value={requestForm.permissions} onChange={(event) => setRequestForm({ ...requestForm, permissions: event.target.value })} /></div>
              <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy === "skill-request" || requestForm.key.trim().length < 2 || requestForm.instructions.trim().length < 10}>{busy === "skill-request" ? <Loader2 size={14} className="spin" /> : null} Request approval</button></div>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
