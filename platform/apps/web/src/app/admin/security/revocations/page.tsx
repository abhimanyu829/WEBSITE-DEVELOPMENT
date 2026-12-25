import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listRevocations } from "@/features/security/security";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Revocations" };

export default async function AdminRevocationsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const revocations = await listRevocations();
  return (
    <>
      <div className="admin-head"><div><h1>Session revocations</h1><p>Distributed revocation records with per-subsystem propagation status and termination verification. External identity provider revocation is tracked separately when Clerk is configured.</p></div></div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1100 }}>
            <thead><tr><th>Created</th><th>Session</th><th>User</th><th>Reason</th><th>Revocation status</th><th>Propagation</th><th>Subsystems</th><th>Completed</th><th>Verification</th><th>SLA</th></tr></thead>
            <tbody>
              {revocations.map((revocation) => {
                const propagation = Array.isArray(revocation.propagation) ? (revocation.propagation as Array<Record<string, unknown>>) : [];
                const verification = revocation.verification as Record<string, unknown> | null;
                const meta = (revocation.metadata ?? {}) as Record<string, unknown>;
                return (
                  <tr key={String(revocation.id)}>
                    <td style={{ whiteSpace: "nowrap" }}>{String(revocation.created_at ?? "").slice(0, 19).replace("T", " ")}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{String(revocation.editor_session_id ?? "-").slice(0, 12)}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{String(revocation.user_id ?? "-").slice(0, 12)}</td>
                    <td style={{ maxWidth: 240 }}>{String(revocation.revocation_reason ?? "-")}</td>
                    <td><span className={`badge ${revocation.revocation_status === "complete" ? "success" : "warn"}`}>{String(revocation.revocation_status)}</span></td>
                    <td><span className={`badge ${revocation.propagation_status === "complete" ? "success" : "warn"}`}>{String(revocation.propagation_status)}</span></td>
                    <td>
                      <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
                        {propagation.map((entry) => (
                          <span key={String(entry.id)} className={`badge ${entry.status === "complete" ? "success" : entry.status === "failed" || entry.status === "pending" ? "warn" : ""}`} style={{ fontSize: 10 }} title={String(entry.detail ?? "")}>{String(entry.subsystem).replace(/_/g, " ")}: {String(entry.status)}</span>
                        ))}
                      </div>
                    </td>
                    <td>{String(revocation.completed_at ?? "-")}</td>
                    <td>{verification ? <span className={`badge ${verification.status === "verified" ? "success" : "danger"}`}>{String(verification.status)}{verification.escalated ? " (escalated)" : ""}</span> : "-"}</td>
                    <td>{meta.durationMs !== undefined ? `${String(meta.durationMs)} ms / ${String(meta.slaMs ?? "?")} ms ${meta.slaMet === false ? "(missed)" : ""}` : "-"}</td>
                  </tr>
                );
              })}
              {revocations.length === 0 && <tr><td colSpan={10} className="muted">No revocation events recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
