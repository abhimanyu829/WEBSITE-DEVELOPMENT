"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Cloud, Loader2, RefreshCw, ShieldCheck, TriangleAlert } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface ManagedDomainOption {
  domainId: string;
  domain: string;
}

export function CloudflarePanel({
  configured,
  profiles,
  configurations,
  events,
  analytics,
  domains,
}: {
  configured: boolean;
  profiles: Array<Record<string, unknown>>;
  configurations: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  analytics: Array<Record<string, unknown>>;
  domains: ManagedDomainOption[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [zoneId, setZoneId] = useState("");
  const [domainId, setDomainId] = useState(domains[0]?.domainId ?? "");
  const [domainName, setDomainName] = useState("");
  const [selectedProfiles, setSelectedProfiles] = useState<Record<string, string>>(
    Object.fromEntries(configurations.map((row) => [String(row.id), String(row.profile_key ?? "basic-website")])),
  );

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    setBusy("connect");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/cloudflare", {
      method: "POST",
      body: {
        ...(domainId ? { domainId } : {}),
        ...(zoneId.trim() ? { zoneId: zoneId.trim() } : {}),
        ...(domainName.trim() ? { domain: domainName.trim().toLowerCase() } : {}),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not connect the Cloudflare zone. CLOUDFLARE_API_TOKEN must be configured.");
      setBusy(null);
      return;
    }
    setNotice("Cloudflare zone connected and verified.");
    setZoneId("");
    setDomainName("");
    setBusy(null);
    router.refresh();
  }

  async function action(configurationId: string, kind: "apply_profile" | "sync") {
    setBusy(`${kind}:${configurationId}`);
    setError(null);
    setNotice(null);
    const body = kind === "apply_profile"
      ? { action: "apply_profile", configurationId, profileKey: selectedProfiles[configurationId] ?? "basic-website" }
      : { action: "sync", configurationId };
    const result = await apiRequest(`/api/cloudflare/action`, { method: "POST", body });
    if (!result.ok) setError(result.error ?? "Cloudflare action failed.");
    else setNotice(kind === "apply_profile" ? "Security profile applied to the live zone." : "Zone configuration synced from Cloudflare.");
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 22 }}>
      {!configured && (
        <div className="alert info">
          <TriangleAlert size={15} />
          <span><strong>Cloudflare is not configured.</strong> Add <code>CLOUDFLARE_API_TOKEN</code> to your environment to connect zones, apply security profiles and sync analytics. All actions fail closed until then.</span>
        </div>
      )}
      {error && <div className="alert error"><TriangleAlert size={15} /> {error}</div>}
      {notice && <div className="alert success"><ShieldCheck size={15} /> {notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><Cloud size={15} style={{ verticalAlign: "-2px" }} /> Connect a Cloudflare zone</h3>
          <p>Link a managed domain or enter a Cloudflare zone ID / zone name. The token is verified against the Cloudflare API before anything is stored.</p>
          <form onSubmit={connect} className="form-grid" style={{ marginTop: 14 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="cf-domain-id">Managed domain</label>
                <select id="cf-domain-id" className="select" value={domainId} onChange={(event) => setDomainId(event.target.value)}>
                  <option value="">None</option>
                  {domains.map((item) => <option key={item.domainId} value={item.domainId}>{item.domain}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cf-zone-id">Zone ID (optional)</label>
                <input id="cf-zone-id" className="input mono" value={zoneId} onChange={(event) => setZoneId(event.target.value)} placeholder="023e105f4ecef8ad9ca31a8372d0c353" />
              </div>
            </div>
            <div className="field">
              <label htmlFor="cf-domain">Zone name (optional)</label>
              <input id="cf-domain" className="input" value={domainName} onChange={(event) => setDomainName(event.target.value)} placeholder="yourbrand.com" />
            </div>
            <div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "connect" || (!zoneId.trim() && !domainName.trim() && !domainId)}>
                {busy === "connect" ? <Loader2 size={14} className="spin" /> : <Cloud size={14} />} Connect zone
              </button>
            </div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Security profiles</h3>
          <div style={{ marginTop: 8 }}>
            {profiles.map((profile) => (
              <div key={String(profile.key ?? profile.profile_key)} className="list-row">
                <div>
                  <div className="primary">{text(profile.name)}</div>
                  <div className="secondary">{text(profile.description)}</div>
                </div>
                <span className="badge mono">{text(profile.key ?? profile.profile_key)}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="glass-card">
        <h3>Configured zones</h3>
        {configurations.length === 0 ? (
          <p className="muted">No Cloudflare zones connected yet.</p>
        ) : (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data-table" style={{ minWidth: 820 }}>
              <thead><tr><th>Domain</th><th>Zone</th><th>Profile</th><th>Status</th><th>Last synced</th><th /></tr></thead>
              <tbody>
                {configurations.map((row) => {
                  const id = String(row.id);
                  return (
                    <tr key={id}>
                      <td>{text(((row.metadata ?? {}) as Record<string, unknown>).zoneName ?? row.domain ?? row.domain_id)}</td>
                      <td className="mono" style={{ fontSize: 11.5 }}>{text(row.zone_id)}</td>
                      <td>
                        <select
                          className="select"
                          style={{ height: 34 }}
                          value={selectedProfiles[id] ?? String(row.profile_key ?? "basic-website")}
                          onChange={(event) => setSelectedProfiles((prev) => ({ ...prev, [id]: event.target.value }))}
                        >
                          {profiles.map((profile) => (
                            <option key={String(profile.key ?? profile.profile_key)} value={String(profile.key ?? profile.profile_key)}>{text(profile.name)}</option>
                          ))}
                        </select>
                      </td>
                      <td><span className={`badge ${row.status === "active" ? "success" : row.status === "failed" ? "danger" : "warn"}`}>{text(row.status)}</span></td>
                      <td>{text(row.last_synced_at ?? row.updated_at, "-")}</td>
                      <td>
                        <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                          <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `apply_profile:${id}`} onClick={() => action(id, "apply_profile")}>
                            {busy === `apply_profile:${id}` ? <Loader2 size={13} className="spin" /> : <ShieldCheck size={13} />} Apply
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `sync:${id}`} onClick={() => action(id, "sync")}>
                            {busy === `sync:${id}` ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Sync
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Security events</h3>
          {events.length === 0 ? <p className="muted">No Cloudflare security events recorded.</p> : events.slice(0, 20).map((event) => (
            <div key={String(event.id)} className="list-row">
              <div>
                <div className="primary">{text(event.event_type ?? event.action)}</div>
                <div className="secondary">{text(event.occurred_at ?? event.created_at)}</div>
              </div>
              <span className="badge info">{text(event.severity ?? "info")}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Analytics</h3>
          {analytics.length === 0 ? <p className="muted">No analytics snapshots yet. Sync a zone to collect real Cloudflare analytics.</p> : analytics.slice(0, 20).map((row) => (
            <div key={String(row.id)} className="list-row">
              <div>
                <div className="primary">Requests: {text(row.requests ?? row.request_count, "0")}</div>
                <div className="secondary">Threats: {text(row.threats ?? row.threat_count, "0")} - Bandwidth: {text(row.bandwidth ?? row.bandwidth_bytes, "0")}</div>
              </div>
              <span className="secondary">{text(row.recorded_at ?? row.created_at)}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
