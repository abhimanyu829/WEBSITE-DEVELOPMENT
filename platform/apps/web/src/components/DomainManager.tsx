"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Check, Globe, Loader2, Plus, Trash2 } from "lucide-react";
import type { CustomDomainRow, ProjectRow } from "@getlayers/shared";

export function DomainManager({
  initialDomains,
  projects,
  cnameTarget,
  currentPeriodEnd,
  fixedSubdomain = null,
  plan = "free",
}: {
  initialDomains: CustomDomainRow[];
  projects: Pick<ProjectRow, "id" | "name" | "slug">[];
  cnameTarget: string;
  currentPeriodEnd: string | null;
  fixedSubdomain?: { url: string; fullDomain: string; isLocked?: boolean } | null;
  plan?: string;
}) {
  const router = useRouter();
  const [domains, setDomains] = useState(initialDomains);
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function addDomain(event: React.FormEvent) {
    event.preventDefault();
    if (!domain.trim() || !projectId) return;
    setBusy("add");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/domains", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, domain: domain.trim().toLowerCase() }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not add the domain.");
        setBusy(null);
        return;
      }
      setDomains((prev) => [json.data.domain, ...prev]);
      setDomain("");
      setNotice("Domain added. Create the CNAME record below, then press Verify DNS.");
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while adding the domain.");
      setBusy(null);
    }
  }

  async function verifyDomain(id: string) {
    setBusy(`verify:${id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/domains/${id}`, { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "DNS verification failed.");
        setBusy(null);
        return;
      }
      setDomains((prev) => prev.map((item) => (item.id === id ? json.data.domain : item)));
      setNotice(json.data.detail ?? "Domain verified.");
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while verifying DNS.");
      setBusy(null);
    }
  }

  async function removeDomain(id: string) {
    if (!window.confirm("Remove this custom domain? Your project stays live on its ABHIBHIDEVELOPER URL.")) return;
    setBusy(`remove:${id}`);
    setError(null);
    try {
      const response = await fetch(`/api/domains/${id}`, { method: "DELETE" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not remove the domain.");
        setBusy(null);
        return;
      }
      setDomains((prev) => prev.filter((item) => item.id !== id));
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while removing the domain.");
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      {fixedSubdomain && (
        <section className="glass-card">
          <h3>Your {plan === "free" ? "free" : "fixed"} subdomain</h3>
          <p className="muted">Every deployed project is served on your locked fixed subdomain, routed through Cloudflare Tunnel with proxied SSL. It cannot be changed on the free tier.</p>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
            <a href={fixedSubdomain.url} target="_blank" rel="noreferrer" className="btn btn-ghost">{fixedSubdomain.url} <ArrowUpRight size={14} /></a>
            <span className="badge">{fixedSubdomain.isLocked === false ? "unlocked" : "locked"}</span>
          </div>
        </section>
      )}
      <section className="glass-card">
        <h3>Connect a custom domain</h3>
        <p>
          Choose a project and enter the domain you want to point at it. Then add a CNAME record at your DNS provider:{" "}
          <code>{cnameTarget}</code>.
        </p>
        {plan === "free" ? (
          <div className="alert info" style={{ marginTop: 16 }}>
            Custom domains are available on paid plans. Upgrade to add your own domain. Your free subdomain is{" "}
            <strong>{fixedSubdomain?.fullDomain ?? "{slug}.abhibhideveloper.tech"}</strong>.{" "}
            <Link href="/pricing" style={{ textDecoration: "underline" }}>Upgrade plan</Link>
          </div>
        ) : projects.length === 0 ? (
          <div className="alert info" style={{ marginTop: 16 }}>
            Create a project first from the <Link href="/templates" style={{ textDecoration: "underline" }}>template library</Link>.
          </div>
        ) : (
          <form onSubmit={addDomain} className="form-grid" style={{ marginTop: 18 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="domain-project">Project</label>
                <select id="domain-project" className="select" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name} ({project.slug})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="domain-name">Domain</label>
                <input id="domain-name" className="input" value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="www.yourbrand.com" autoComplete="off" />
                <span className="hint">Use a subdomain such as www or studio. Apex domains need ALIAS/ANAME support at your DNS provider.</span>
              </div>
            </div>
            <div>
              <button type="submit" className="btn btn-primary" disabled={busy === "add" || !domain.trim()}>
                {busy === "add" ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
                {busy === "add" ? "Adding…" : "Add domain"}
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="glass-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>Connected domains</h3>
          <span className="badge">{domains.length} domain{domains.length === 1 ? "" : "s"}</span>
        </div>
        {domains.length === 0 ? (
          <div className="empty-state" style={{ padding: "36px 20px" }}>
            <Globe size={24} style={{ color: "var(--muted)" }} />
            <h3 style={{ fontSize: 18 }}>No custom domains yet.</h3>
            <p>Publish your project on its ABHIBHIDEVELOPER URL first, then connect a branded domain here.</p>
          </div>
        ) : (
          <div className="table-wrap" style={{ border: 0 }}>
            <table className="data-table" style={{ minWidth: 760 }}>
              <thead>
                <tr>
                  <th>Domain</th>
                  <th>Project</th>
                  <th>DNS record</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {domains.map((item) => {
                  const project = projects.find((p) => p.id === item.project_id);
                  const verified = item.verification_status === "verified";
                  return (
                    <tr key={item.id}>
                      <td>
                        <div className="cell-main">{item.domain}</div>
                        <div className="cell-sub">added {new Date(item.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</div>
                      </td>
                      <td>{project ? project.name : item.project_id.slice(0, 8)}</td>
                      <td>
                        <span className="mono" style={{ fontSize: 11.5 }}>CNAME → {item.cname_target}</span>
                      </td>
                      <td>
                        <span className={`badge ${verified ? "success" : "warn"}`}>{verified ? "Verified · SSL active" : "Pending DNS"}</span>
                      </td>
                      <td>
                        <div className="cell-actions" style={{ justifyContent: "flex-end" }}>
                          {!verified && (
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => verifyDomain(item.id)} disabled={busy === `verify:${item.id}`}>
                              {busy === `verify:${item.id}` ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
                              Verify DNS
                            </button>
                          )}
                          <button type="button" className="btn btn-danger btn-sm" onClick={() => removeDomain(item.id)} disabled={busy === `remove:${item.id}`} aria-label={`Remove ${item.domain}`}>
                            {busy === `remove:${item.id}` ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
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
        {currentPeriodEnd && (
          <p className="faint" style={{ fontSize: 12, marginTop: 14 }}>
            Domain slots reset with your billing period on {new Date(currentPeriodEnd).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}. Removing a domain frees a slot immediately.
          </p>
        )}
      </section>

      <div className="alert info">
        <ArrowUpRight size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
        <span>
          In local demo mode with the default <code>sites.abhihideveloper.local</code> target, verification is simulated. Set <code>CUSTOM_DOMAIN_CNAME_TARGET</code> to your real edge hostname and verification performs a live CNAME lookup.
        </span>
      </div>
    </div>
  );
}
