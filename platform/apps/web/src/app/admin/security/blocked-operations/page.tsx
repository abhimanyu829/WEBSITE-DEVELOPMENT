import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listBlockedOperations } from "@/features/security/security";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Blocked operations" };

export default async function AdminBlockedOperationsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const operations = await listBlockedOperations();
  return (
    <>
      <div className="admin-head"><div><h1>Blocked operations</h1><p>Every policy denial with reason, severity, session, user, tool and timestamp derived from security events.</p></div></div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1000 }}>
            <thead><tr><th>When</th><th>Event</th><th>Category</th><th>Severity</th><th>Reason</th><th>Session</th><th>User</th><th>Tool</th><th>Risk</th></tr></thead>
            <tbody>
              {operations.map((operation) => (
                <tr key={String(operation.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{String(operation.createdAt ?? "").slice(0, 19).replace("T", " ")}</td>
                  <td className="mono">{String(operation.eventType)}</td>
                  <td>{String(operation.category)}</td>
                  <td><span className={`badge ${operation.severity === "critical" ? "danger" : operation.severity === "high" ? "warn" : ""}`}>{String(operation.severity)}</span></td>
                  <td style={{ maxWidth: 320 }}>{String(operation.reason ?? "-")}</td>
                  <td>{operation.sessionId ? <Link href={`/admin/security/live-sessions/${String(operation.sessionId)}?orgId=${encodeURIComponent(String(operation.orgId))}`} className="mono" style={{ fontSize: 11, textDecoration: "underline" }}>{String(operation.sessionId).slice(0, 10)}...</Link> : "-"}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{String(operation.userId ?? "-").slice(0, 12)}</td>
                  <td>{String(operation.toolName ?? "-")}</td>
                  <td>{String(operation.riskScore ?? 0)}</td>
                </tr>
              ))}
              {operations.length === 0 && <tr><td colSpan={9} className="muted">No blocked operations recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
