"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminDomains({
  registeredDomains,
  customDomains,
  registrars,
  registrations,
  certificates,
}: {
  registeredDomains: Array<Record<string, unknown>>;
  customDomains: Array<Record<string, unknown>>;
  registrars: Array<Record<string, unknown>>;
  registrations: Array<Record<string, unknown>>;
  certificates: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [registrarKey, setRegistrarKey] = useState(String(registrars[0]?.key ?? ""));
  const [status, setStatus] = useState<"active" | "disabled">("active");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function updateRegistrar(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/domains", {
      method: "POST",
      body: { action: "set_registrar_status", key: registrarKey, status, reason: reason.trim() },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not update the registrar status. Elevated permission is required.");
      setBusy(false);
      return;
    }
    setNotice(`Registrar ${registrarKey} marked ${status}.`);
    setReason("");
    setBusy(false);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Registrars</h3>
          <p>Domain status is computed from real provider state. Disabling a registrar fails availability checks and registrations closed for it.</p>
          <div style={{ marginTop: 8 }}>
            {registrars.map((registrar) => (
              <div key={String(registrar.key ?? registrar.id)} className="list-row">
                <div>
                  <div className="primary">{text(registrar.name ?? registrar.key)} <span className="mono faint" style={{ fontSize: 11 }}>{text(registrar.key)}</span></div>
                  <div className="secondary">Default TLD {text(registrar.default_tld ?? registrar.tld, "-")} - credentials are read from the environment; unconfigured registrars fail closed.</div>
                </div>
                <span className={`badge ${registrar.status === "active" ? "success" : registrar.status === "disabled" ? "danger" : "warn"}`}>{text(registrar.status, "unknown")}</span>
              </div>
            ))}
            {registrars.length === 0 && <p className="muted">No registrars seeded.</p>}
          </div>
          <form onSubmit={updateRegistrar} className="form-grid" style={{ marginTop: 14 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="adm-reg">Registrar</label>
                <select id="adm-reg" className="select" value={registrarKey} onChange={(event) => setRegistrarKey(event.target.value)}>
                  {registrars.map((registrar) => <option key={String(registrar.key ?? registrar.id)} value={String(registrar.key ?? registrar.id)}>{text(registrar.name ?? registrar.key)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="adm-status">Status</label>
                <select id="adm-status" className="select" value={status} onChange={(event) => setStatus(event.target.value as "active" | "disabled")}>
                  <option value="active">active</option>
                  <option value="disabled">disabled</option>
                </select>
              </div>
            </div>
            <div className="field"><label htmlFor="adm-reason">Reason (audited)</label><input id="adm-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy || !registrarKey || reason.trim().length < 4}>{busy ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save registrar status</button></div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Certificates</h3>
          {certificates.length === 0 ? <p className="muted">No SSL certificates issued yet.</p> : certificates.slice(0, 15).map((cert) => (
            <div key={String(cert.id)} className="list-row">
              <div>
                <div className="primary">{text(cert.common_name ?? cert.domain, "-")}</div>
                <div className="secondary">Issuer {text(cert.issuer, "-")} - expires {text(cert.expires_at ?? cert.not_after, "-")}</div>
              </div>
              <span className={`badge ${cert.status === "issued" || cert.status === "active" ? "success" : cert.status === "failed" ? "danger" : "warn"}`}>{text(cert.status)}</span>
            </div>
          ))}
        </section>
      </div>

      <section className="glass-card">
        <h3>Registered domains</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 820 }}>
            <thead><tr><th>Domain</th><th>Workspace</th><th>Registrar</th><th>Status</th><th>Expires</th></tr></thead>
            <tbody>
              {registeredDomains.map((row) => (
                <tr key={String(row.id)}>
                  <td className="mono">{text(row.domain)}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{text(row.org_id, "-").slice(0, 13)}...</td>
                  <td>{text(row.registrar_key ?? row.registrar, "-")}</td>
                  <td><span className={`badge ${row.status === "active" ? "success" : "warn"}`}>{text(row.status)}</span></td>
                  <td>{text(row.expires_at, "-")}</td>
                </tr>
              ))}
              {registeredDomains.length === 0 && <tr><td colSpan={5} className="muted">No registered domains.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="glass-card">
        <h3>Custom domains</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 860 }}>
            <thead><tr><th>Domain</th><th>Workspace</th><th>Verification</th><th>SSL</th><th>Production ready</th></tr></thead>
            <tbody>
              {customDomains.map((row) => (
                <tr key={String(row.id)}>
                  <td className="mono">{text(row.domain)}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{text(row.org_id, "-").slice(0, 13)}...</td>
                  <td><span className={`badge ${row.verification_status === "verified" ? "success" : "warn"}`}>{text(row.verification_status)}</span></td>
                  <td>{text(row.ssl_status, "not issued")}</td>
                  <td><span className={`badge ${row.production_ready ? "success" : ""}`}>{row.production_ready ? "yes" : "no"}</span></td>
                </tr>
              ))}
              {customDomains.length === 0 && <tr><td colSpan={5} className="muted">No custom domains.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {registrations.length > 0 && (
        <section className="glass-card">
          <h3>Registrations</h3>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data-table" style={{ minWidth: 760 }}>
              <thead><tr><th>Domain</th><th>Registrar</th><th>Status</th><th>Provider ref</th><th>Created</th></tr></thead>
              <tbody>
                {registrations.slice(0, 40).map((row) => (
                  <tr key={String(row.id)}>
                    <td className="mono">{text(row.domain)}</td>
                    <td>{text(row.registrar_key ?? row.registrar, "-")}</td>
                    <td><span className={`badge ${row.status === "completed" || row.status === "active" ? "success" : "warn"}`}>{text(row.status)}</span></td>
                    <td className="mono" style={{ fontSize: 11 }}>{text(row.provider_reference ?? row.provider_ref, "-")}</td>
                    <td>{text(row.created_at, "-")}</td>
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
