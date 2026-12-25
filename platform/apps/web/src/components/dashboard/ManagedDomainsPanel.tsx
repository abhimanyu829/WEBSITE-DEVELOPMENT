"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Globe, Loader2, Plus, Search, ShieldCheck, Trash2, TriangleAlert } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface ProjectOption {
  id: string;
  name: string;
}

interface ManagedDomain {
  id: string;
  customDomainId: string | null;
  domain: string;
  status: string;
  productionReady: boolean;
  reasons: string[];
  verificationStatus: string | null;
  dnsStatus: string | null;
  sslStatus: string | null;
  sslExpiresAt: string | null;
  instructions: { txtName: string; txtValue: string; cnameHost: string; cnameTarget: string };
}

export function ManagedDomainsPanel({
  projects,
  domains: initialDomains,
}: {
  projects: ProjectOption[];
  domains: ManagedDomain[];
}) {
  const router = useRouter();
  const [domains, setDomains] = useState(initialDomains);
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [domain, setDomain] = useState("");
  const [searchDomain, setSearchDomain] = useState("");
  const [availability, setAvailability] = useState<Record<string, unknown> | null>(null);
  const [acmeInstructions, setAcmeInstructions] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    setBusy("connect");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ domain: ManagedDomain }>("/api/domains/managed", {
      method: "POST",
      body: { projectId, domain: domain.trim().toLowerCase() },
    });
    if (!result.ok || !result.data?.domain) {
      setError(result.error ?? "Could not connect the managed domain.");
      setBusy(null);
      return;
    }
    setDomains((prev) => [result.data!.domain, ...prev]);
    setDomain("");
    setNotice("Domain added. Follow the DNS instructions, then verify ownership and DNS.");
    setBusy(null);
    router.refresh();
  }

  async function act(customDomainId: string, action: "verify" | "dns" | "acme_create" | "acme_complete") {
    setBusy(`${action}:${customDomainId}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>(`/api/domains/managed/${customDomainId}`, { method: "POST", body: { action } });
    if (!result.ok) {
      setError(result.error ?? `Action ${action} failed.`);
      setBusy(null);
      return;
    }
    if (action === "acme_create" && result.data) {
      setAcmeInstructions({
        txtName: String(result.data.txtName ?? ""),
        txtValue: String(result.data.txtValue ?? ""),
        orderUrl: String(result.data.orderUrl ?? ""),
      });
      setNotice("ACME order created. Publish the DNS-01 TXT record, then complete the order.");
    } else {
      const updated = result.data?.domain as ManagedDomain | undefined;
      if (updated) setDomains((prev) => prev.map((item) => (item.customDomainId === customDomainId ? updated : item)));
      setNotice(`Domain action ${action.replace("_", " ")} completed.`);
    }
    setBusy(null);
    router.refresh();
  }

  async function remove(customDomainId: string) {
    if (!window.confirm("Remove this managed domain from the project? DNS records and certificates are not deleted at the provider.")) return;
    setBusy(`remove:${customDomainId}`);
    setError(null);
    const result = await apiRequest(`/api/domains/managed/${customDomainId}`, { method: "DELETE" });
    if (!result.ok) setError(result.error ?? "Could not remove the domain.");
    else {
      setDomains((prev) => prev.filter((item) => item.customDomainId !== customDomainId));
      setNotice("Managed domain removed from this workspace.");
    }
    setBusy(null);
    router.refresh();
  }

  async function checkAvailability(event: React.FormEvent) {
    event.preventDefault();
    setBusy("availability");
    setError(null);
    setAvailability(null);
    const result = await apiRequest<Record<string, unknown>>(`/api/domains/availability?domain=${encodeURIComponent(searchDomain.trim().toLowerCase())}`);
    if (!result.ok) setError(result.error ?? "Availability check failed. Registrar credentials may not be configured.");
    else setAvailability(result.data);
    setBusy(null);
  }

  async function register() {
    const target = searchDomain.trim().toLowerCase();
    if (!target) return;
    if (!window.confirm(`Purchase ${target} through the configured registrar? This creates a real registration request.`)) return;
    setBusy("register");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/domains/register", { method: "POST", body: { domain: target, years: 1 } });
    if (!result.ok) setError(result.error ?? "Domain registration failed. Registrar credentials may not be configured.");
    else setNotice(`${target} registered. You can now connect it to a project.`);
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 22 }}>
      {error && <div className="alert error"><TriangleAlert size={15} /> {error}</div>}
      {notice && <div className="alert success"><CheckCircle2 size={15} /> {notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><Globe size={15} style={{ verticalAlign: "-2px" }} /> Connect a managed domain</h3>
          <p>Status is computed only from real verification, DNS, certificate and assignment state. A domain is never marked active until every check passes.</p>
          {projects.length === 0 ? (
            <p className="muted">Create a project first from the template library.</p>
          ) : (
            <form onSubmit={connect} className="form-grid" style={{ marginTop: 14 }}>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="md-project">Project</label>
                  <select id="md-project" className="select" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="md-domain">Domain</label>
                  <input id="md-domain" className="input" value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="www.yourbrand.com" autoComplete="off" />
                </div>
              </div>
              <div>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "connect" || !projectId || domain.trim().length < 4}>
                  {busy === "connect" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Add managed domain
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="glass-card">
          <h3>Buy a new domain</h3>
          <p>Availability checks and registrations call the configured registrar (Cloudflare Registrar, Namecheap or Porkbun). Without credentials these actions fail closed.</p>
          <form onSubmit={checkAvailability} className="form-row" style={{ marginTop: 14, alignItems: "end" }}>
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor="reg-domain">Domain to check</label>
              <input id="reg-domain" className="input" value={searchDomain} onChange={(event) => setSearchDomain(event.target.value)} placeholder="yourbrand.com" autoComplete="off" />
            </div>
            <button type="submit" className="btn btn-soft btn-sm" disabled={busy === "availability" || searchDomain.trim().length < 4}>
              {busy === "availability" ? <Loader2 size={14} className="spin" /> : <Search size={14} />} Check availability
            </button>
          </form>
          {availability && (
            <div className="alert info" style={{ marginTop: 12 }}>
              <div style={{ display: "grid", gap: 6 }}>
                <span><strong>{text(availability.domain, searchDomain)}</strong> via {text(availability.registrar, "registrar")}: {availability.available === true ? "available" : availability.available === false ? "not available" : "status unknown"}</span>
                {availability.price !== undefined && <span>Price: {text(availability.currency, "INR")} {text(availability.price)}</span>}
                {availability.available === true && (
                  <div>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy === "register"} onClick={register}>
                      {busy === "register" ? <Loader2 size={14} className="spin" /> : null} Register for 1 year
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {acmeInstructions && (
        <div className="alert info">
          <div style={{ display: "grid", gap: 6 }}>
            <strong>ACME DNS-01 challenge</strong>
            <span>Create TXT record <code className="mono">{acmeInstructions.txtName}</code> with value <code className="mono" style={{ overflowWrap: "anywhere" }}>{acmeInstructions.txtValue}</code>, then press &quot;Complete certificate&quot; on the domain.</span>
          </div>
        </div>
      )}

      {domains.length === 0 ? (
        <div className="empty-state">
          <h3>No managed domains</h3>
          <p>Add a domain to start ownership verification, DNS checks and automated SSL.</p>
        </div>
      ) : (
        domains.map((item) => (
          <section key={item.id} className="glass-card">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "start" }}>
              <div>
                <h3 style={{ margin: 0 }}>{item.domain}</h3>
                <p style={{ margin: "6px 0 0" }}>
                  <span className={`badge ${item.productionReady ? "success" : item.status === "failed" ? "danger" : "warn"}`}>{item.status.replace(/_/g, " ")}</span>{" "}
                  {item.productionReady ? <span className="badge success"><ShieldCheck size={11} /> Production ready</span> : <span className="badge">Not production ready</span>}
                </p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `verify:${item.customDomainId}`} onClick={() => item.customDomainId && act(item.customDomainId, "verify")}>Verify ownership</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `dns:${item.customDomainId}`} onClick={() => item.customDomainId && act(item.customDomainId, "dns")}>Check DNS</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `acme_create:${item.customDomainId}`} onClick={() => item.customDomainId && act(item.customDomainId, "acme_create")}>Create certificate</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `acme_complete:${item.customDomainId}`} onClick={() => item.customDomainId && act(item.customDomainId, "acme_complete")}>Complete certificate</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `remove:${item.customDomainId}`} onClick={() => item.customDomainId && remove(item.customDomainId)}><Trash2 size={13} /></button>
              </div>
            </div>
            {item.reasons.length > 0 && (
              <ul style={{ margin: "12px 0 0", paddingLeft: 18 }}>
                {item.reasons.map((reason) => <li key={reason} className="muted" style={{ fontSize: 12.5 }}>{reason}</li>)}
              </ul>
            )}
            <dl className="kv" style={{ marginTop: 14 }}>
              <dt>Ownership</dt><dd>{text(item.verificationStatus, "pending")}</dd>
              <dt>DNS</dt><dd>{text(item.dnsStatus, "pending")}</dd>
              <dt>Certificate</dt><dd>{text(item.sslStatus, "not issued")}{item.sslExpiresAt ? ` (expires ${formatDateText(item.sslExpiresAt)})` : ""}</dd>
              <dt>Assignment</dt><dd>{text(item.status)}</dd>
              <dt>TXT verification</dt><dd><code className="mono" style={{ fontSize: 11.5 }}>{item.instructions.txtName} = {item.instructions.txtValue}</code></dd>
              <dt>CNAME</dt><dd><code className="mono" style={{ fontSize: 11.5 }}>{item.instructions.cnameHost} -&gt; {item.instructions.cnameTarget}</code></dd>
            </dl>
          </section>
        ))
      )}
    </div>
  );
}

function formatDateText(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-IN", { year: "numeric", month: "short", day: "numeric" });
}
