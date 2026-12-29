import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { ensureEmailSeed } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email schedules" };

export default async function AdminEmailSchedulesPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  await ensureEmailSeed();
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("email_outbox", {}, { orderBy: "scheduled_at", ascending: true, limit: 300 });
  const scheduled = rows.filter((row) => ["pending", "processing"].includes(String(row.status)));
  const automations = await store.list<Record<string, unknown>>("email_automation_runs", { status: "waiting" }, { orderBy: "next_action_at", ascending: true, limit: 100 });
  return (
    <>
      <div className="admin-head"><div><h1>Scheduled sends</h1><p>Delayed outbox items and waiting automation steps. Worker cron jobs process due items; schedules are database-driven and admin-editable.</p></div></div>
      <section className="glass-card" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>Pending / delayed outbox items</h3>
        {scheduled.length === 0 ? <p className="faint">No delayed or pending items.</p> : <div className="table-wrap"><table className="data-table"><thead><tr><th>Event</th><th>Category</th><th>Status</th><th>Scheduled</th><th>Attempts</th><th>Error</th></tr></thead><tbody>{scheduled.map((row) => <tr key={String(row.id)}><td className="mono" style={{ fontSize: 11 }}>{String(row.event_key ?? "")}</td><td>{String(row.category_key ?? "")}</td><td>{String(row.status ?? "")}</td><td style={{ fontSize: 11 }}>{String(row.scheduled_at ?? "")}</td><td>{String(row.attempts ?? 0)}</td><td>{String(row.last_error ?? "-")}</td></tr>)}</tbody></table></div>}
      </section>
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Waiting automation runs</h3>
        {automations.length === 0 ? <p className="faint">No automation runs waiting for a scheduled step.</p> : <div className="table-wrap"><table className="data-table"><thead><tr><th>Run</th><th>Next step</th><th>Next action at</th><th>Started</th><th>Rule</th></tr></thead><tbody>{automations.map((run) => <tr key={String(run.id)}><td className="mono" style={{ fontSize: 11 }}>{String(run.id).slice(0, 12)}…</td><td>{String(run.current_step ?? 0)}</td><td style={{ fontSize: 11 }}>{String(run.next_action_at ?? "")}</td><td style={{ fontSize: 11 }}>{String(run.started_at ?? "")}</td><td><Link href={`/admin/email/automation/${String(run.rule_id)}`} className="mono" style={{ fontSize: 11 }}>{String(run.rule_id)}</Link></td></tr>)}</tbody></table></div>}
      </section>
    </>
  );
}
