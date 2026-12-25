"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ShieldOff } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminConnectorCatalog({ catalog: initialCatalog, accounts: initialAccounts, events: initialEvents, vault }: {
  catalog: Array<Record<string, unknown>>;
  accounts: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  vault: Record<string, unknown>;
}) {
  const router = useRouter();
  const [catalog, setCatalog] = useState(initialCatalog);
  const [accounts, setAccounts] = useState(initialAccounts);
  const [events, setEvents] = useState(initialEvents);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    const result = await apiRequest<{ catalog: Array<Record<string, unknown>>; accounts: Array<Record<string, unknown>>; events: Array<Record<string, unknown>> }>("/api/admin/connectors/catalog");
    if (result.ok && result.data) {
      if (result.data.catalog) setCatalog(result.data.catalog);
      if (result.data.accounts) setAccounts(result.data.accounts);
      if (result.data.events) setEvents(result.data.events);
    }
  }

  async function revoke(accountId: string) {
    if (reason.trim().length < 4) {
      setError("Enter a reason (4+ characters) before revoking account grants.");
      return;
    }
    setBusy(accountId);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ revokedGrants: number }>("/api/admin/connectors/catalog", {
      method: "POST",
      body: { action: "revoke_account_grants", accountId, reason: reason.trim() },
    });
    if (!result.ok) setError(result.error ?? "Could not revoke account grants.");
    else {
      setNotice(`Revoked ${result.data?.revokedGrants ?? 0} session grant(s) for ${accountId}.`);
      setReason("");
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
        <h3>Connector catalog</h3>
        <p>Only providers with a real adapter, auth flow, connection test and documented operations are shown as <strong>available</strong>. Everything else is <strong>coming soon</strong> and not connectable. Vault key versions: {Array.isArray(vault.keyVersions) ? (vault.keyVersions as unknown[]).join(", ") : "-"} (KMS key id metadata: {text(vault.kmsKeyId)}; the gateway holds the key material, never the model).</p>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 1000 }}>
            <thead><tr><th>Service</th><th>Kind</th><th>Status</th><th>Adapter</th><th>Required feature</th><th>Min plan</th><th>Operations</th></tr></thead>
            <tbody>
              {catalog.map((row) => (
                <tr key={String(row.service_key)}>
                  <td><strong>{text(row.name)}</strong><div className="mono faint" style={{ fontSize: 10 }}>{text(row.service_key)}</div></td>
                  <td>{text(row.kind)}</td>
                  <td><span className={`badge ${row.status === "available" ? "success" : "warn"}`}>{row.status === "available" ? "available" : "coming soon"}</span></td>
                  <td>{row.adapter_available ? "yes" : "no"}</td>
                  <td className="mono" style={{ fontSize: 10 }}>{text(row.required_feature_key)}</td>
                  <td>{text(row.min_plan_key)}</td>
                  <td className="faint" style={{ fontSize: 11 }}>{Array.isArray(row.operations) ? (row.operations as Array<Record<string, unknown>>).map((op) => text(op.key)).join(", ") || "none" : "none"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="glass-card">
        <h3>Connected accounts (capability handles only)</h3>
        <p>OAuth/API keys are stored AES-256-GCM encrypted with AAD binding service/alias/record/credential type/key version. Account views expose only an opaque credential handle, never secret material.</p>
        <div className="field" style={{ maxWidth: 420, marginTop: 8 }}><label htmlFor="cc-reason">Revocation reason (audited)</label><input id="cc-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
        {accounts.length === 0 ? <p className="muted" style={{ marginTop: 10 }}>No connector accounts in this workspace.</p> : accounts.map((account) => (
          <div key={String(account.id)} className="list-row">
            <div>
              <div className="primary">{text(account.service_key)} · {text(account.alias)} <span className={`badge ${account.status === "connected" ? "success" : "warn"}`}>{text(account.status)}</span></div>
              <div className="secondary mono" style={{ fontSize: 11 }}>handle: {text(account.credentialHandle ?? account.credential_handle)} · scopes: {Array.isArray(account.scopes) ? (account.scopes as unknown[]).join(", ") : "-"}</div>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void revoke(String(account.id))}>{busy === String(account.id) ? <Loader2 size={13} className="spin" /> : <ShieldOff size={13} />} Revoke all grants</button>
          </div>
        ))}
      </section>
      <section className="glass-card">
        <h3>Gateway events</h3>
        {events.length === 0 ? <p className="muted">No connector gateway events recorded yet.</p> : events.slice(0, 25).map((event) => (
          <div key={String(event.id)} className="list-row">
            <div>
              <div className="primary mono">{text(event.event_type)} · {text(event.service_key)}</div>
              <div className="secondary">{text(event.status)} {event.error_code ? `· ${text(event.error_code)}` : ""}</div>
            </div>
            <span className="faint">{text(event.created_at)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
