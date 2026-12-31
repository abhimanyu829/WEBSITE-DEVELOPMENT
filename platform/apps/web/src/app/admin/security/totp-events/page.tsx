import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdminPage } from "@/lib/auth";
import { listAdminTotpEvents, type AdminTotpEventType } from "@getlayers/admin-totp";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - TOTP events" };

const EVENT_TYPES: AdminTotpEventType[] = [
  "setup_started",
  "setup_completed",
  "setup_failed",
  "verify_success",
  "verify_failed_code",
  "verify_failed_device",
  "verify_failed_replay",
  "verify_rate_limited",
  "verify_locked_out",
  "session_created",
  "session_refreshed",
  "session_expired",
  "session_revoked",
  "session_invalid_attempt",
  "recovery_attempted",
  "recovery_success",
  "recovery_failed",
  "enrollment_revoked",
  "device_re_registered",
  "used_code_replay_blocked",
];

function value(params: Record<string, string | string[] | undefined>, key: string): string {
  const raw = params[key];
  return typeof raw === "string" ? raw.trim() : "";
}

export default async function AdminTotpEventsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePlatformAdminPage();
  const params = await searchParams;
  const eventTypeRaw = value(params, "eventType");
  const eventType = EVENT_TYPES.includes(eventTypeRaw as AdminTotpEventType) ? (eventTypeRaw as AdminTotpEventType) : undefined;
  const email = value(params, "email");
  const from = value(params, "from");
  const to = value(params, "to");

  const all = await listAdminTotpEvents({
    limit: 500,
    ...(eventType ? { eventType } : {}),
    ...(email ? { email } : {}),
  });
  const fromMs = from ? Date.parse(`${from}T00:00:00.000Z`) : null;
  const toMs = to ? Date.parse(`${to}T23:59:59.999Z`) : null;
  const events = all.filter((row) => {
    const created = row.created_at ? Date.parse(row.created_at) : NaN;
    if (fromMs !== null && Number.isFinite(fromMs) && Number.isFinite(created) && created < fromMs) return false;
    if (toMs !== null && Number.isFinite(toMs) && Number.isFinite(created) && created > toMs) return false;
    return true;
  });
  const suspicious = events.filter((row) => row.event_type === "verify_failed_device" || row.event_type === "verify_failed_replay");

  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Admin TOTP events</h1>
          <p>Audit trail for admin enrollment, verification, sessions and recovery. Secret values, recovery codes and session tokens are never recorded here.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link href="/admin/security/totp-status" className="btn btn-ghost btn-sm">TOTP status</Link>
          <Link href="/admin/security" className="btn btn-ghost btn-sm">Security operations</Link>
        </div>
      </div>

      {suspicious.length > 0 && (
        <section className="glass-card" style={{ marginBottom: 16 }}>
          <h3>Suspicious activity</h3>
          <p>Device-fingerprint mismatches and replayed TOTP codes are highlighted for review.</p>
          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table className="data-table" style={{ minWidth: 760 }}>
              <thead>
                <tr><th>When</th><th>Event</th><th>Email</th><th>IP</th><th>Reason</th></tr>
              </thead>
              <tbody>
                {suspicious.slice(0, 10).map((row, index) => (
                  <tr key={`suspicious-${String(row.id ?? `${row.created_at}-${index}`)}`}>
                    <td className="mono" style={{ fontSize: 11 }}>{row.created_at ?? "-"}</td>
                    <td><span className="badge danger">{row.event_type}</span></td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{row.email ?? "-"}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{row.ip_address ?? "-"}</td>
                    <td>{row.reason ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="glass-card" style={{ marginBottom: 16 }}>
        <form method="get" style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", alignItems: "end" }}>
          <div className="field">
            <label htmlFor="totp-event-type">Event type</label>
            <select id="totp-event-type" name="eventType" className="select" defaultValue={eventType ?? ""}>
              <option value="">All events</option>
              {EVENT_TYPES.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="totp-event-email">Email</label>
            <input id="totp-event-email" name="email" className="input" defaultValue={email} placeholder="admin email" />
          </div>
          <div className="field">
            <label htmlFor="totp-event-from">From</label>
            <input id="totp-event-from" name="from" type="date" className="input" defaultValue={from} />
          </div>
          <div className="field">
            <label htmlFor="totp-event-to">To</label>
            <input id="totp-event-to" name="to" type="date" className="input" defaultValue={to} />
          </div>
          <div>
            <button type="submit" className="btn btn-primary btn-sm">Filter</button>
          </div>
        </form>
      </section>

      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead>
              <tr><th>Timestamp</th><th>Event</th><th>Email</th><th>IP</th><th>Reason</th><th>Metadata</th></tr>
            </thead>
            <tbody>
              {events.map((row, index) => (
                <tr key={String(row.id ?? `${row.created_at}-${index}`)}>
                  <td className="mono" style={{ fontSize: 11 }}>{row.created_at ?? "-"}</td>
                  <td>
                    <span className={`badge ${row.event_type.includes("failed") || row.event_type.includes("invalid") || row.event_type.includes("replay") ? "danger" : row.event_type.includes("success") || row.event_type === "setup_completed" ? "success" : "info"}`}>
                      {row.event_type}
                    </span>
                  </td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{row.email ?? "-"}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{row.ip_address ?? "-"}</td>
                  <td>{row.reason ?? "-"}</td>
                  <td className="mono" style={{ fontSize: 11, maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {Object.keys(row.metadata ?? {}).length > 0 ? JSON.stringify(row.metadata) : "-"}
                  </td>
                </tr>
              ))}
              {events.length === 0 && <tr><td colSpan={6} className="muted">No TOTP events match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
