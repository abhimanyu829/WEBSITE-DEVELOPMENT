import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getSecurityPolicyView } from "@/features/security/security";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security policies" };

export default async function AdminSecurityPoliciesPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("agent.terminal_policy.manage");
  const view = await getSecurityPolicyView();
  const profiles = Array.isArray(view.terminalProfiles) ? (view.terminalProfiles as Array<Record<string, unknown>>) : [];
  const controls = (view.globalControls ?? {}) as Record<string, boolean>;
  const thresholds = (view.riskThresholds ?? {}) as Record<string, unknown>;
  return (
    <>
      <div className="admin-head">
        <div><h1>Security policies</h1><p>Allowlisted terminal command profiles, global emergency controls and risk thresholds. Every change is versioned/audited and applies to the next policy evaluation.</p></div>
      </div>
      <div className="usage-grid">
        {Object.entries(thresholds).map(([key, value]) => <div key={key} className="usage-card"><div className="usage-card-head"><span>Risk threshold: {key}</span><b>{String(value)}</b></div></div>)}
        <div className="usage-card"><div className="usage-card-head"><span>Disabled global controls</span><b>{Object.values(controls).filter(Boolean).length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Terminal profiles</span><b>{profiles.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Alert recipients</span><b>{Array.isArray(view.alertRecipients) ? (view.alertRecipients as unknown[]).length : 0}</b></div></div>
      </div>
      <section className="glass-card" style={{ marginTop: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>Terminal command profiles</h3>
          <Link href="/admin/security/policies/new" className="btn btn-primary btn-sm">New profile</Link>
        </div>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 1080 }}>
            <thead><tr><th>Profile</th><th>Allowed executables</th><th>Allowed operations</th><th>CWD</th><th>Limits</th><th>Egress</th><th>Approval</th><th>Version</th><th /></tr></thead>
            <tbody>
              {profiles.map((profile) => (
                <tr key={String(profile.id)}>
                  <td><div className="cell-main">{String(profile.name)}</div><div className="cell-sub mono">{String(profile.key)}</div></td>
                  <td className="mono" style={{ fontSize: 11 }}>{Array.isArray(profile.allowed_executables) ? (profile.allowed_executables as unknown[]).join(", ") : "-"}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{Array.isArray(profile.allowed_operations) ? (profile.allowed_operations as unknown[]).join(", ") : "-"}</td>
                  <td className="mono">{String(profile.cwd_constraint ?? "/workspace")}</td>
                  <td style={{ fontSize: 11 }}>{String(profile.max_timeout_ms)} ms / {String(profile.max_memory_mb)} MB</td>
                  <td><span className={`badge ${profile.network_egress_allowed ? "success" : ""}`}>{profile.network_egress_allowed ? "allowlisted" : "denied"}</span></td>
                  <td><span className={`badge ${profile.approval_required ? "warn" : ""}`}>{profile.approval_required ? "required" : "auto"}</span></td>
                  <td>v{String(profile.version ?? 1)}</td>
                  <td><Link href={`/admin/security/policies/${String(profile.id)}`} className="btn btn-ghost btn-sm">Edit</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="glass-card" style={{ marginTop: 16 }}>
        <h3>Global emergency controls</h3>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
          {Object.entries(controls).map(([key, disabled]) => (
            <span key={key} className={`badge ${disabled ? "danger" : "success"}`}>{key.replace(/_/g, " ")}: {disabled ? "DISABLED" : "enabled"}</span>
          ))}
        </div>
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link href="/admin/security/settings" className="btn btn-ghost btn-sm">Manage rules &amp; thresholds</Link>
          <Link href="/admin/agents/terminal-policies" className="btn btn-ghost btn-sm">Terminal policy manager</Link>
          <Link href="/admin/agents/network-policies" className="btn btn-ghost btn-sm">Network egress policy</Link>
        </div>
      </section>
    </>
  );
}
