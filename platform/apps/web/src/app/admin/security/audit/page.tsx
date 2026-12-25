import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listSecurityAudit } from "@/features/security/security";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security audit" };

export default async function AdminSecurityAuditPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.audit.read");
  const entries = await listSecurityAudit();
  return (
    <>
      <div className="admin-head"><div><h1>Security audit log</h1><p>Filtered view of security-relevant administrative actions: emergency interventions, incident updates, policy changes, break-glass access and session revocations.</p></div></div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1000 }}>
            <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Resource</th><th>Metadata</th></tr></thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={String(entry.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{String(entry.created_at ?? "").slice(0, 19).replace("T", " ")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{String(entry.actor_user_id ?? "system").slice(0, 12)}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{String(entry.action)}</td>
                  <td>{String(entry.resource_type)} / {String(entry.resource_id ?? "-").slice(0, 12)}</td>
                  <td className="mono" style={{ fontSize: 11, maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={JSON.stringify(entry.metadata ?? {})}>{JSON.stringify(entry.metadata ?? {})}</td>
                </tr>
              ))}
              {entries.length === 0 && <tr><td colSpan={5} className="muted">No security audit entries.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
