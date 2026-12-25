import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { getCustomProviderHealthDashboard } from "@/features/custom-providers/admin";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Custom provider health" };

export default async function CustomProviderHealthPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("model.provider.manage");
  const data = await getCustomProviderHealthDashboard();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Custom provider health</h1>
          <p>Health checks run every 60 seconds for enabled providers. Down providers are excluded from Studio routing and callers fall back to the Phase 6 model gateway without showing an error.</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link href="/admin/models/providers" className="btn btn-ghost btn-sm">Providers</Link>
          <Link href="/admin/models/providers/plan-policies" className="btn btn-ghost btn-sm">Plan policies</Link>
        </div>
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1000 }}>
            <thead><tr><th>Provider</th><th>Status</th><th>Last check</th><th>24h uptime</th><th>Env var</th><th>Recent events (last 10)</th></tr></thead>
            <tbody>
              {data.providers.map((provider) => {
                const key = String(provider.providerKey ?? provider.provider_key);
                const status = String(provider.healthStatus ?? provider.health_status ?? "unknown");
                const events = Array.isArray(provider.recentEvents) ? (provider.recentEvents as Array<Record<string, unknown>>) : [];
                return (
                  <tr key={key}>
                    <td><Link href={`/admin/models/providers/${encodeURIComponent(key)}`} className="cell-main">{text(provider.displayName ?? provider.display_name ?? key)}</Link><div className="cell-sub mono">{key}</div></td>
                    <td><span className={`badge ${status === "healthy" ? "success" : status === "degraded" ? "warn" : status === "down" ? "danger" : ""}`}>{status}</span></td>
                    <td className="mono" style={{ fontSize: 11 }}>{text(provider.lastHealthCheckAt ?? provider.last_health_check_at, "never")}</td>
                    <td>{provider.uptime24h === null || provider.uptime24h === undefined ? "-" : `${text(provider.uptime24h)}%`}</td>
                    <td><span className="mono">{text(provider.apiKeyEnvVar ?? provider.api_key_env_var)}</span> <span className={`badge ${provider.envConfigured ? "success" : "danger"}`}>{provider.envConfigured ? "✅" : "❌"}</span></td>
                    <td>
                      <div style={{ display: "grid", gap: 2 }}>
                        {events.map((event, index) => (
                          <span key={String(event.id ?? index)} className="mono" style={{ fontSize: 11 }}>{text(event.eventType ?? event.event_type)}: {event.success ? "ok" : "fail"} {text(event.latencyMs ?? event.latency_ms, "-")}ms {text(event.errorCode ?? event.error_code, "")}</span>
                        ))}
                        {events.length === 0 && <span className="muted">No events</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {data.providers.length === 0 && <tr><td colSpan={6} className="muted">No custom providers yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
