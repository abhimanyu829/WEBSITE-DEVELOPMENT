"use client";

import { useEffect, useState } from "react";
import { Cable, Loader2, ShieldCheck } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function ConnectorsPanel({ sessionId }: { sessionId: string }) {
  const [catalog, setCatalog] = useState<Array<Record<string, unknown>>>([]);
  const [accounts, setAccounts] = useState<Array<Record<string, unknown>>>([]);
  const [grants, setGrants] = useState<Array<Record<string, unknown>>>([]);
  const [serviceKey, setServiceKey] = useState("stripe");
  const [alias, setAlias] = useState("default");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    const result = await apiRequest<Record<string, unknown>>(`/api/studio/connectors?sessionId=${encodeURIComponent(sessionId)}`);
    if (result.ok && result.data) {
      setCatalog(Array.isArray(result.data.catalog) ? (result.data.catalog as Array<Record<string, unknown>>) : []);
      setAccounts(Array.isArray(result.data.accounts) ? (result.data.accounts as Array<Record<string, unknown>>) : []);
      setGrants(Array.isArray(result.data.grants) ? (result.data.grants as Array<Record<string, unknown>>) : []);
    }
  }

  useEffect(() => {
    void load();
  }, [sessionId]);

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    setBusy("connect");
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>("/api/studio/connectors/connect", {
      method: "POST",
      body: { serviceKey, alias, credentials: apiKey ? { apiKey } : {}, authType: "api_key" },
    });
    if (!result.ok) setError(`${result.code ? `[${result.code}] ` : ""}${result.error ?? "Could not connect the account."}`);
    else {
      setNotice(`Connected ${serviceKey} (${alias}). Secret stored in the gateway AES-256-GCM vault; agent only receives a capability handle.`);
      setApiKey("");
      await load();
    }
    setBusy(null);
  }

  async function grant(accountId: string) {
    setBusy(`grant:${accountId}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>("/api/studio/connectors/grants", {
      method: "POST",
      body: { sessionId, accountId },
    });
    if (!result.ok) setError(`${result.code ? `[${result.code}] ` : ""}${result.error ?? "Could not grant the connector to this session."}`);
    else {
      setNotice(`Granted session capability ${text(result.data?.capabilityHandle)}. Without a session grant the agent gets GRANT_REQUIRED.`);
      await load();
    }
    setBusy(null);
  }

  async function execute(grantId: string, key: string) {
    setBusy(`exec:${grantId}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>("/api/studio/connectors/execute", {
      method: "POST",
      body: { sessionId, grantId, serviceKey: key, operation: "list_customers", input: { limit: 1 } },
    });
    if (!result.ok) setError(`${result.code ? `[${result.code}] ` : ""}${result.error ?? "Connector execution failed closed."}`);
    else setNotice(`Connector operation executed through the gateway: ${JSON.stringify(result.data).slice(0, 200)}`);
    setBusy(null);
  }

  const available = catalog.filter((row) => row.status === "available");

  return (
    <section className="glass-card">
      <h3><Cable size={15} style={{ verticalAlign: "-2px" }} /> App connectors</h3>
      <p className="faint" style={{ fontSize: 12, marginTop: 4 }}>
        Only providers marked <strong>available</strong> have a real adapter, auth, connection test and documented operations. Others are coming soon and not connectable. External calls fail closed on signature, entitlement, expiry or provider failure.
      </p>
      {error && <div className="alert error" style={{ marginTop: 10 }}>{error}</div>}
      {notice && <div className="alert success" style={{ marginTop: 10 }}>{notice}</div>}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
        {catalog.map((row) => (
          <span key={String(row.service_key)} className={`badge ${row.status === "available" ? "success" : "warn"}`} title={text(row.required_feature_key)}>
            {text(row.name)} · {row.status === "available" ? "available" : "coming soon"}
          </span>
        ))}
      </div>
      <form onSubmit={connect} className="form-grid" style={{ marginTop: 12 }}>
        <div className="form-row">
          <div className="field">
            <label htmlFor="cp-service">Service</label>
            <select id="cp-service" className="select" value={serviceKey} onChange={(event) => setServiceKey(event.target.value)}>
              {available.map((row) => <option key={String(row.service_key)} value={String(row.service_key)}>{text(row.name)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="cp-alias">Alias</label>
            <input id="cp-alias" className="input mono" value={alias} onChange={(event) => setAlias(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="cp-key">API key (stored encrypted, never returned)</label>
            <input id="cp-key" className="input" type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sk_test_..." />
          </div>
        </div>
        <div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || !serviceKey || !alias.trim()}>
            {busy === "connect" ? <Loader2 size={14} className="spin" /> : <Cable size={14} />} Connect account
          </button>
        </div>
      </form>
      <div style={{ marginTop: 12, display: "grid", gap: 6 }}>
        {accounts.length === 0 ? <p className="muted" style={{ fontSize: 12, margin: 0 }}>No connector accounts connected in this workspace.</p> : accounts.map((account) => (
          <div key={String(account.id)} className="list-row">
            <div>
              <div className="primary">{text(account.service_key)} · {text(account.alias)} <span className={`badge ${account.status === "connected" ? "success" : "warn"}`}>{text(account.status)}</span></div>
              <div className="secondary mono" style={{ fontSize: 11 }}>handle: {text(account.credential_handle ?? account.credentialHandle)}</div>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void grant(String(account.id))}>
              {busy === `grant:${String(account.id)}` ? <Loader2 size={13} className="spin" /> : <ShieldCheck size={13} />} Grant to session
            </button>
          </div>
        ))}
      </div>
      {grants.length > 0 && (
        <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
          <strong style={{ fontSize: 13 }}>Session grants</strong>
          {grants.map((grantRow) => (
            <div key={String(grantRow.id)} className="list-row">
              <div>
                <div className="primary mono" style={{ fontSize: 11 }}>{text(grantRow.id)}</div>
                <div className="secondary">account {text(grantRow.account_id)} · {text(grantRow.status)}</div>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void execute(String(grantRow.id), String(grantRow.service_key ?? serviceKey))}>
                {busy === `exec:${String(grantRow.id)}` ? <Loader2 size={13} className="spin" /> : null} Test operation
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
