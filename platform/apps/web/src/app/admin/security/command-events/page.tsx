import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Command events" };

export default async function AdminCommandEventsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const store = getStore();
  const events = await store.list<Record<string, unknown>>("terminal_execution_events", {}, { orderBy: "occurred_at", ascending: false, limit: 300 });
  const decisions = await store.list<Record<string, unknown>>("terminal_policy_decisions", {}, { orderBy: "created_at", ascending: false, limit: 200 });
  return (
    <>
      <div className="admin-head"><div><h1>Command events</h1><p>Structured terminal execution event stream and policy decisions. Raw output is never stored unredacted; view redacted output inside the terminal inspector.</p></div></div>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Execution events</h3>
          {events.map((event) => (
            <div key={String(event.id)} className="list-row">
              <div><div className="primary">{String(event.event_type)}</div><div className="secondary">{JSON.stringify(event.detail ?? {})}</div></div>
              <span className="faint" style={{ fontSize: 11 }}>{String(event.occurred_at ?? event.created_at ?? "")}</span>
            </div>
          ))}
          {events.length === 0 && <p className="muted">No terminal events.</p>}
        </section>
        <section className="glass-card">
          <h3>Recent policy decisions</h3>
          {decisions.map((decision) => (
            <div key={String(decision.id)} className="list-row">
              <div><div className="primary">{String(decision.decision)} - {String(decision.code)}</div><div className="secondary">{String(decision.reason ?? "")}</div></div>
              {decision.terminal_request_id ? <Link href={`/admin/security/terminal/${String(decision.terminal_request_id)}`} className="btn btn-ghost btn-sm">Inspect</Link> : null}
            </div>
          ))}
          {decisions.length === 0 && <p className="muted">No policy decisions yet.</p>}
        </section>
      </div>
    </>
  );
}
