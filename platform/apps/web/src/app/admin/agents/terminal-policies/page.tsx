import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { TerminalProfileForm } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Terminal policies" };

export default async function AdminTerminalPoliciesPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("agent.terminal_policy.manage");
  await ensureAgentSeed();
  const store = getStore();
  const [profiles, rules] = await Promise.all([
    store.list<Record<string, unknown>>("terminal_execution_profiles", {}, { orderBy: "priority", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("terminal_operation_rules", {}, { orderBy: "priority", ascending: true, limit: 200 }),
  ]);
  return (
    <>
      <div className="admin-head">
        <div><h1>Terminal command policies</h1><p>Allowlisted command profiles with executables, argument constraints, working directory restriction, resource budgets, network permissions and approval requirements. Every profile is versioned and audited; changes require elevated security permission.</p></div>
      </div>
      <section className="glass-card" style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>Profiles</h3>
          <Link href="/admin/agents/terminal-policies/new" className="btn btn-primary btn-sm">New profile</Link>
        </div>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 1080 }}>
            <thead><tr><th>Profile</th><th>Allowed executables</th><th>Operations</th><th>CWD</th><th>Limits</th><th>Egress</th><th>Approval</th><th>Version</th><th /></tr></thead>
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
                  <td><Link href={`/admin/agents/terminal-policies/${String(profile.id)}`} className="btn btn-ghost btn-sm">Edit</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="glass-card">
        <h3>Operation rules</h3>
        {rules.length === 0 ? <p className="muted">No explicit operation rules configured; profiles and dangerous-operation detection remain enforced at every request.</p> : (
          <div className="table-wrap">
            <table className="data-table" style={{ minWidth: 760 }}>
              <thead><tr><th>Profile</th><th>Rule type</th><th>Pattern</th><th>Action</th><th>Reason</th><th>Priority</th></tr></thead>
              <tbody>
                {rules.map((rule) => (
                  <tr key={String(rule.id)}>
                    <td>{String(rule.profile_key)}</td><td>{String(rule.rule_type)}</td><td className="mono">{String(rule.pattern)}</td><td><span className="badge danger">{String(rule.action)}</span></td><td>{String(rule.reason ?? "-")}</td><td>{String(rule.priority)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="faint" style={{ fontSize: 11.5, marginTop: 10 }}>Precedence: platform security rules &gt; admin security policy &gt; workspace policy &gt; project policy &gt; user-approved task permissions &gt; agent task requirements. The agent/model cannot grant itself additional terminal permissions.</p>
      </section>
    </>
  );
}

export { TerminalProfileForm };
