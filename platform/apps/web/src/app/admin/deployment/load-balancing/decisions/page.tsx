import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listLoadBalancingDecisions } from "@/features/production-upgrade/servers";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Load Balancing Decisions" };

export default async function AdminLoadBalancingDecisionsPage() {
  await requirePlatformAdminPage();
  const decisions = await listLoadBalancingDecisions({ isAdmin: true, limit: 300 });
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Load Balancing Decisions</h1>
          <p>Every selection, failover retry and capacity-exhausted event with algorithm scores and candidate servers.</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/load-balancing">Back</Link>
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1100 }}>
            <thead><tr><th>Decision</th><th>Algorithm</th><th>Status</th><th>Attempt</th><th>Selected server</th><th>Org</th><th>Reason</th><th>Scores</th><th>At</th></tr></thead>
            <tbody>
              {decisions.map((decision) => (
                <tr key={String(decision.id)}>
                  <td className="mono" style={{ fontSize: 11 }}>{text(decision.id).slice(0, 8)}</td>
                  <td>{text(decision.decision_algorithm)}</td>
                  <td><span className={`badge ${decision.status === "failover" ? "warn" : decision.status === "failed" || decision.status === "capacity_exhausted" ? "danger" : "success"}`}>{text(decision.status)}</span></td>
                  <td>{text(decision.attempt)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(decision.selected_server, "-")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(decision.org_id, "-")}</td>
                  <td>{text(decision.decision_reason, "-")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(decision.scores ?? {}).slice(0, 180)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(decision.decided_at ?? decision.created_at, "-")}</td>
                </tr>
              ))}
              {decisions.length === 0 && <tr><td colSpan={9} className="muted">No load balancing decisions yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
