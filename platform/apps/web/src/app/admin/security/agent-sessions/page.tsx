import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Agent sessions" };

export default async function AdminAgentSessionsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const store = getStore();
  const runs = await store.list<Record<string, unknown>>("agent_runs", {}, { orderBy: "created_at", ascending: false, limit: 200 });
  const sessions = await store.list<Record<string, unknown>>("editor_sessions", {}, { limit: 500 });
  const sessionById = new Map(sessions.map((s) => [String(s.id), s]));
  return (
    <>
      <div className="admin-head">
        <div><h1>Agent sessions</h1><p>All multi-step agent runs with state, approval level, token/cost metadata and sanitized summaries. Raw prompts and source are not shown in this overview.</p></div>
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1080 }}>
            <thead><tr><th>Created</th><th>Session</th><th>Task type</th><th>State</th><th>Approval</th><th>Tokens</th><th>Cost</th><th>Credits</th><th>Summary</th></tr></thead>
            <tbody>
              {runs.map((run) => {
                const session = sessionById.get(String(run.session_id));
                return (
                  <tr key={String(run.id)}>
                    <td style={{ whiteSpace: "nowrap" }}>{String(run.created_at ?? "").slice(0, 19).replace("T", " ")}</td>
                    <td><Link href={`/admin/security/live-sessions/${String(run.session_id)}?orgId=${encodeURIComponent(String(run.org_id))}`} className="mono" style={{ fontSize: 11, textDecoration: "underline" }}>{String(run.session_id).slice(0, 10)}...</Link><div className="cell-sub">{session ? String(session.status) : "-"}</div></td>
                    <td>{String(run.task_type)}</td>
                    <td><span className={`badge ${run.state === "COMPLETED" ? "success" : ["FAILED", "BLOCKED", "CANCELLED"].includes(String(run.state)) ? "danger" : "info"}`}>{String(run.state)}</span></td>
                    <td>Level {String(run.approval_level ?? 2)}</td>
                    <td>{String(run.token_input ?? 0)} / {String(run.token_output ?? 0)}</td>
                    <td>{String(run.cost_estimate ?? 0)}</td>
                    <td>{run.credit_charged ? "yes" : "no"}</td>
                    <td style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{String(run.summary ?? "-")}</td>
                  </tr>
                );
              })}
              {runs.length === 0 && <tr><td colSpan={9} className="muted">No agent runs yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
