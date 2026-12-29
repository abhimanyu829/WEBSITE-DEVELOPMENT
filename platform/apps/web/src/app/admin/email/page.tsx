import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailAdminOverview } from "@/features/email/service";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email control plane" };

export default async function AdminEmailOverviewPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const overview = await getEmailAdminOverview();
  const analytics = (overview.analytics ?? {}) as Record<string, unknown>;
  const totals = (analytics.totals ?? {}) as Record<string, number>;
  const rates = (analytics.rates ?? {}) as Record<string, number>;
  const counts = (overview.counts ?? {}) as Record<string, number>;
  const providers = (overview.providers ?? []) as Array<Record<string, unknown>>;
  const recentMessages = (overview.recentMessages ?? []) as Array<Record<string, unknown>>;
  const templates = (overview.templates ?? []) as Array<Record<string, unknown>>;
  const links: Array<[string, string]> = [
    ["Templates", "/admin/email/templates"],
    ["Categories", "/admin/email/categories"],
    ["Providers", "/admin/email/providers"],
    ["Routing", "/admin/email/routing"],
    ["Automation", "/admin/email/automation"],
    ["Schedules", "/admin/email/schedules"],
    ["Preferences", "/admin/email/preferences"],
    ["Analytics", "/admin/email/analytics"],
    ["Deliverability", "/admin/email/analytics/deliverability"],
    ["Bounces", "/admin/email/analytics/bounces"],
    ["Clicks", "/admin/email/analytics/clicks"],
    ["Opens", "/admin/email/analytics/opens"],
    ["Queue", "/admin/email/queue"],
    ["DLQ", "/admin/email/dlq"],
    ["Logs", "/admin/email/logs"],
    ["Compliance", "/admin/email/compliance"],
    ["Sender domains", "/admin/email/sender-domains"],
    ["Test send", "/admin/email/test"],
  ];
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Email control plane</h1>
          <p>Admin-controlled outbox, multi-provider failover, premium templates, automation, compliance, deliverability and analytics. Existing OTP and invoice flows route through the compatibility shim into this event bus.</p>
        </div>
        <Link href="/admin/email/test" className="btn btn-ghost btn-sm">Send test email</Link>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 12, marginBottom: 18 }}>
        {[["Sent today", counts.sentToday], ["Total messages", counts.messages], ["Templates", counts.templates], ["Active templates", counts.activeTemplates], ["Categories", counts.categories], ["Enabled providers", counts.enabledProviders], ["Queue depth", analytics.queueDepth], ["DLQ", analytics.dlqCount]].map(([label, value]) => (
          <div key={String(label)} className="glass-card" style={{ padding: 16 }}><span className="faint" style={{ fontSize: 11 }}>{String(label)}</span><div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>{Number(value ?? 0).toLocaleString()}</div></div>
        ))}
      </div>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <div style={{ display: "grid", gap: 16 }}>
          <section className="glass-card">
            <h3 style={{ marginTop: 0 }}>Deliverability (last 24h rolling)</h3>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10 }}>
              {[["Delivery rate", `${Number(rates.deliveryRate ?? 0)}%`], ["Bounce rate", `${Number(rates.bounceRate ?? 0)}%`], ["Complaint rate", `${Number(rates.complaintRate ?? 0)}%`], ["Open rate", `${Number(rates.openRate ?? 0)}%`], ["Click rate", `${Number(rates.clickRate ?? 0)}%`], ["Deliverability score", `${Number(rates.deliverabilityScore ?? 100)}`]].map(([label, value]) => (
                <div key={label}><span className="faint" style={{ fontSize: 11 }}>{label}</span><div style={{ fontSize: 19, fontWeight: 700 }}>{value}</div></div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 14, fontSize: 12 }}>
              <span>Sent: {Number(totals.sent ?? 0).toLocaleString()}</span><span>Delivered: {Number(totals.delivered ?? 0).toLocaleString()}</span><span>Bounced: {Number(totals.bounced ?? 0).toLocaleString()}</span><span>Complained: {Number(totals.complained ?? 0).toLocaleString()}</span><span>Opened: {Number(totals.opened ?? 0).toLocaleString()}</span><span>Clicked: {Number(totals.clicked ?? 0).toLocaleString()}</span>
            </div>
          </section>
          <section className="glass-card">
            <h3 style={{ marginTop: 0 }}>Recent failures</h3>
            {(Array.isArray(analytics.recentFailures) ? (analytics.recentFailures as Array<Record<string, unknown>>) : []).length === 0 ? <p className="faint">No recent failures.</p> : (
              <table className="data-table"><thead><tr><th>Event</th><th>Category</th><th>Status</th><th>Attempts</th><th>Error</th></tr></thead><tbody>
                {(analytics.recentFailures as Array<Record<string, unknown>>).slice(0, 8).map((row) => <tr key={String(row.id)}><td className="mono" style={{ fontSize: 11 }}>{String(row.eventKey ?? "")}</td><td>{String(row.categoryKey ?? "")}</td><td>{String(row.status ?? "")}</td><td>{String(row.attempts ?? 0)}</td><td>{String(row.lastError ?? "-")}</td></tr>)}
              </tbody></table>
            )}
          </section>
        </div>
        <div style={{ display: "grid", gap: 16 }}>
          <section className="glass-card">
            <h3 style={{ marginTop: 0 }}>Provider health</h3>
            {providers.map((provider) => (
              <div key={String(provider.providerKey)} className="list-row">
                <div><div className="primary">{String(provider.displayName ?? provider.providerKey)}</div><div className="faint" style={{ fontSize: 11 }}>{provider.apiKeyConfigured ? "env configured" : "env missing"} · {provider.isEnabled ? "enabled" : "disabled"}</div></div>
                <span className={`badge ${provider.healthStatus === "healthy" ? "success" : provider.healthStatus === "down" ? "danger" : "warn"}`}>{String(provider.healthStatus ?? "unknown")}</span>
              </div>
            ))}
          </section>
          <section className="glass-card">
            <h3 style={{ marginTop: 0 }}>All email tools</h3>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{links.map(([label, href]) => <Link key={href} href={href} className="btn btn-ghost btn-sm">{label}</Link>)}</div>
          </section>
          <section className="glass-card">
            <h3 style={{ marginTop: 0 }}>Top templates</h3>
            {(Array.isArray(analytics.topTemplates) ? (analytics.topTemplates as Array<Record<string, unknown>>) : []).map((row) => <div key={String(row.templateKey)} className="list-row"><span className="mono" style={{ fontSize: 12 }}>{String(row.templateKey)}</span><span className="badge">{String(row.count)}</span></div>)}
            {templates.slice(0, 5).map((template) => <div key={String(template.id)} className="list-row"><Link href={`/admin/email/templates/${String(template.id)}`}>{String(template.template_key)}</Link><span className="badge">{String(template.status)}</span></div>)}
          </section>
        </div>
      </div>
      <section className="glass-card" style={{ marginTop: 16 }}>
        <h3 style={{ marginTop: 0 }}>Recent messages</h3>
        {recentMessages.length === 0 ? <p className="faint">No email messages yet.</p> : <div className="table-wrap"><table className="data-table"><thead><tr><th>Recipient</th><th>Template</th><th>Category</th><th>Provider</th><th>Status</th><th>Created</th></tr></thead><tbody>{recentMessages.map((row) => <tr key={String(row.id)}><td>{String(row.recipientMasked ?? "")}</td><td className="mono" style={{ fontSize: 11 }}>{String(row.templateKey ?? "")}</td><td>{String(row.categoryKey ?? "")}</td><td>{String(row.providerKey ?? "")}</td><td>{String(row.status ?? "")}</td><td style={{ fontSize: 11 }}>{String(row.createdAt ?? "")}</td></tr>)}</tbody></table></div>}
      </section>
    </>
  );
}
