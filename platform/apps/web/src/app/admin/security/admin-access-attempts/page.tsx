import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdminPage } from "@/lib/auth";
import { requireSecurityPagePermission } from "@/features/security/guard";
import {
  listAdminAccessAttempts,
  type AdminAccessAttemptRow,
  type AdminAccessOutcome,
} from "@getlayers/admin-access";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Admin access attempts" };

const OUTCOMES: AdminAccessOutcome[] = ["granted", "not_allowlisted", "unauthenticated", "middleware_denied"];

function value(params: Record<string, string | string[] | undefined>, key: string): string {
  const raw = params[key];
  return typeof raw === "string" ? raw.trim() : "";
}

export default async function AdminAccessAttemptsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.audit.read");
  const params = await searchParams;
  const outcomeRaw = value(params, "outcome");
  const outcome = OUTCOMES.includes(outcomeRaw as AdminAccessOutcome) ? (outcomeRaw as AdminAccessOutcome) : null;
  const email = value(params, "email");
  const ip = value(params, "ip");
  const attempts: AdminAccessAttemptRow[] = await listAdminAccessAttempts({
    limit: 200,
    ...(outcome ? { outcome } : {}),
    ...(email ? { email } : {}),
    ...(ip ? { ip } : {}),
  });
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Admin access attempts</h1>
          <p>Every granted, denied and unauthenticated attempt against the secret admin surface. Rows older than 90 days are cleaned up automatically by the worker job.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link href="/admin/security" className="btn btn-ghost btn-sm">Security operations</Link>
          <Link href="/admin/security/audit" className="btn btn-ghost btn-sm">Audit log</Link>
        </div>
      </div>

      <section className="glass-card" style={{ marginBottom: 16 }}>
        <form method="get" style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", alignItems: "end" }}>
          <div className="field">
            <label htmlFor="attempt-outcome">Outcome</label>
            <select id="attempt-outcome" name="outcome" className="select" defaultValue={outcome ?? ""}>
              <option value="">All outcomes</option>
              {OUTCOMES.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="attempt-email">Email</label>
            <input id="attempt-email" name="email" className="input" defaultValue={email} placeholder="attempted email" />
          </div>
          <div className="field">
            <label htmlFor="attempt-ip">IP</label>
            <input id="attempt-ip" name="ip" className="input" defaultValue={ip} placeholder="1.2.3.4" />
          </div>
          <div>
            <button type="submit" className="btn btn-primary btn-sm">Filter</button>
          </div>
        </form>
      </section>

      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1000 }}>
            <thead>
              <tr><th>Outcome</th><th>Email attempted</th><th>User ID</th><th>IP</th><th>Path</th><th>Method</th><th>User agent</th><th>When</th></tr>
            </thead>
            <tbody>
              {attempts.map((attempt, index) => (
                <tr key={String(attempt.id ?? `${attempt.created_at}-${index}`)}>
                  <td><span className={`badge ${attempt.outcome === "granted" ? "success" : attempt.outcome === "not_allowlisted" || attempt.outcome === "middleware_denied" ? "danger" : "warn"}`}>{attempt.outcome}</span></td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{attempt.email ?? "-"}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{attempt.user_id ?? "-"}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{attempt.ip ?? "-"}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{attempt.path}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{attempt.method ?? "-"}</td>
                  <td style={{ fontSize: 11.5, maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }} title={attempt.user_agent ?? undefined}>{attempt.user_agent ?? "-"}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{attempt.created_at ?? "-"}</td>
                </tr>
              ))}
              {attempts.length === 0 && <tr><td colSpan={8} className="muted">No admin access attempts match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
