import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listTargetHistory } from "@/features/production-upgrade/targets";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Deployment Target History" };

export default async function AdminDeploymentTargetHistoryPage() {
  await requirePlatformAdminPage();
  const events = await listTargetHistory();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Deployment Target History</h1>
          <p>Audited checklist changes. Every change is applied immediately to the next deployment.</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/targets">Back to checklist</Link>
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Key</th><th>Action</th><th>Before</th><th>After</th><th>Reason</th><th>Actor</th><th>At</th></tr></thead>
            <tbody>
              {events.map((event) => (
                <tr key={String(event.id)}>
                  <td className="mono">{text(event.config_key)}</td>
                  <td><span className="badge">{text(event.action)}</span></td>
                  <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(event.before ?? {}).slice(0, 220)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(event.after ?? {}).slice(0, 220)}</td>
                  <td>{text(event.reason, "-")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(event.actor_user_id, "-")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(event.created_at, "-")}</td>
                </tr>
              ))}
              {events.length === 0 && <tr><td colSpan={7} className="muted">No checklist changes recorded yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
