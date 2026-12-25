"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiRequest, text } from "@/lib/api-client";

type Row = Record<string, unknown>;

export function AdminSubdomains({ subdomains, events }: { subdomains: Row[]; events: Row[] }) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return subdomains;
    return subdomains.filter((row) => `${String(row.orgName ?? "")} ${String(row.subdomain ?? "")} ${String(row.fullDomain ?? "")} ${String(row.orgId ?? "")}`.toLowerCase().includes(q));
  }, [subdomains, search]);

  async function call(key: string, fn: () => Promise<{ ok: boolean; error?: string | null }>, success: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await fn();
    if (!result.ok) {
      setError(result.error ?? "Action failed.");
      setBusy(null);
      return;
    }
    setNotice(success);
    setBusy(null);
    router.refresh();
  }

  async function change(row: Row) {
    const newSubdomain = window.prompt(`New subdomain for ${String(row.fullDomain)} (letters, numbers, dashes)`);
    if (!newSubdomain || !newSubdomain.trim()) return;
    const reason = window.prompt("Reason for admin subdomain change (audited, elevated + domains.subdomain.manage permission)");
    if (!reason || reason.trim().length < 4) return;
    let breakGlassRequestId: string | null = null;
    if (row.isLocked === true) {
      breakGlassRequestId = window.prompt("This subdomain is locked. Enter an approved break-glass request ID (MFA/dual approval required):");
      if (!breakGlassRequestId) return;
    }
    await call(`change:${String(row.id)}`, async () => {
      const result = await apiRequest(`/api/admin/domains/subdomains/${String(row.id)}/change`, {
        method: "POST",
        body: { newSubdomain: newSubdomain.trim(), reason: reason.trim(), ...(breakGlassRequestId ? { breakGlassRequestId: breakGlassRequestId.trim() } : {}) },
      });
      return { ok: result.ok, error: result.error };
    }, "Subdomain changed; DNS/tunnel route and audit log updated.");
  }

  async function recreateTunnel(row: Row) {
    const reason = window.prompt("Reason to recreate the Cloudflare Tunnel route/DNS for this subdomain (audited)");
    if (!reason || reason.trim().length < 4) return;
    await call(`tunnel:${String(row.id)}`, async () => {
      const result = await apiRequest("/api/admin/domains/cloudflare-tunnels", {
        method: "POST",
        body: { action: "recreate_tunnel", subdomainId: String(row.id), reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Tunnel route/DNS recreated for subdomain.");
  }

  async function toggleUnlock(row: Row) {
    const reason = window.prompt(`Reason to ${row.isLocked ? "unlock" : "lock"} this subdomain (audited)`);
    if (!reason || reason.trim().length < 4) return;
    await call(`unlock:${String(row.id)}`, async () => {
      const result = await apiRequest(`/api/admin/domains/subdomains/${String(row.id)}/unlock`, {
        method: "POST",
        body: { isLocked: !(row.isLocked === true), reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, row.isLocked ? "Subdomain unlocked." : "Subdomain locked.");
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="field" style={{ maxWidth: 420 }}>
        <label htmlFor="sub-search">Search org, subdomain or full domain</label>
        <input id="sub-search" className="input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="acme or acme.abhibhideveloper.tech" />
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1050 }}>
            <thead><tr><th>Organization</th><th>Subdomain</th><th>Tunnel</th><th>Locked</th><th>Created</th><th>Actions</th></tr></thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={String(row.id)}>
                  <td><div className="cell-main">{text(row.orgName, "-")}</div><div className="cell-sub mono">{text(row.orgId)} · {text(row.orgPlan, "-")}</div></td>
                  <td><Link href={`/admin/domains/subdomains/${String(row.id)}`} className="mono">{text(row.fullDomain)}</Link><div className="cell-sub">{text(row.url)}</div></td>
                  <td><span className={`badge ${row.routeStatus === "active" ? "success" : "warn"}`}>{text(row.tunnelStatus)}</span><div className="cell-sub">{text(row.routeStatus)}</div></td>
                  <td><span className={`badge ${row.isLocked ? "warn" : "success"}`}>{row.isLocked ? "locked" : "unlocked"}</span>{row.planLocked ? <div className="cell-sub">plan: free locked</div> : null}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(row.createdAt, "-")}</td>
                  <td>
                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `change:${String(row.id)}`} onClick={() => change(row)}>Change subdomain</button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `unlock:${String(row.id)}`} onClick={() => toggleUnlock(row)}>{row.isLocked ? "Unlock" : "Lock"}</button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `tunnel:${String(row.id)}`} onClick={() => recreateTunnel(row)}>Recreate tunnel</button>
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && <tr><td colSpan={6} className="muted">No subdomains match.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section className="glass-card">
        <h3>Recent subdomain events</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 780 }}>
            <thead><tr><th>Event</th><th>Org</th><th>Details</th><th>Actor</th><th>At</th></tr></thead>
            <tbody>
              {events.slice(0, 40).map((event) => (
                <tr key={String(event.id ?? event.created_at)}>
                  <td><span className="badge">{text(event.event_type ?? event.eventType)}</span></td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(event.org_id ?? event.orgId, "-")}</td>
                  <td className="mono" style={{ fontSize: 11, whiteSpace: "pre-wrap", maxWidth: 420 }}>{JSON.stringify(event.details ?? {}).slice(0, 240)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(event.actor_user_id ?? event.actorUserId, "-")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(event.created_at ?? event.createdAt, "-")}</td>
                </tr>
              ))}
              {events.length === 0 && <tr><td colSpan={5} className="muted">No subdomain events.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
