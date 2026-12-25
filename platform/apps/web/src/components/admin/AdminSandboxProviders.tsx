"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiRequest, text } from "@/lib/api-client";

interface AdapterView {
  adapter_key?: string;
  adapterKey?: string;
  displayName?: string;
  display_name?: string;
  kind?: string;
  isEnabled?: boolean;
  is_enabled?: boolean;
  isDefault?: boolean;
  is_default?: boolean;
  envConfigured?: boolean;
  env_configured?: boolean;
  envStatus?: { configured?: boolean; vars?: Array<{ name: string; configured: boolean }>; missing?: string[] };
  canEnable?: boolean;
  healthStatus?: string;
  health_status?: string;
  lastHealthCheckAt?: string | null;
  config?: Record<string, unknown>;
}

export function AdminSandboxProviders({ adapters }: { adapters: AdapterView[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function call(key: string, fn: () => Promise<{ ok: boolean; error?: string | null }>, success: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await fn();
    if (!result.ok) {
      setError(result.error ?? "Action failed.");
      setBusy(null);
      return;
    }
    setNotice(success);
    setBusy(null);
    router.refresh();
  }

  function reasonFor(label: string): string | null {
    const reason = window.prompt(`Reason to ${label} (audited, elevated admin required)`);
    if (!reason || reason.trim().length < 4) return null;
    return reason.trim();
  }

  async function mutate(adapterKey: string, action: string, label: string) {
    const reason = reasonFor(label);
    if (!reason) return;
    await call(`${adapterKey}:${action}`, async () => {
      const result = await apiRequest("/api/admin/deployment/sandbox-providers", { method: "POST", body: { action, adapterKey, reason } });
      return { ok: result.ok, error: result.error };
    }, `${adapterKey} ${action} completed.`);
  }

  async function provisionTest(adapterKey: string) {
    const reason = reasonFor(`provision test ${adapterKey}`);
    if (!reason) return;
    await call(`${adapterKey}:provision`, async () => {
      const result = await apiRequest("/api/admin/deployment/sandbox-providers", { method: "POST", body: { action: "provision_test", adapterKey, reason } });
      return { ok: result.ok, error: result.error };
    }, `Provision test for ${adapterKey} ran.`);
  }

  async function healthCheck(adapterKey: string) {
    await call(`${adapterKey}:health`, async () => {
      const result = await apiRequest(`/api/admin/deployment/sandbox-providers/${encodeURIComponent(adapterKey)}/health`, { method: "POST", body: { reason: "manual health check" } });
      return { ok: result.ok, error: result.error };
    }, `Health check ran for ${adapterKey}.`);
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 980 }}>
            <thead>
              <tr><th>Adapter</th><th>Environment variables</th><th>Health</th><th>Enabled</th><th>Default</th><th>Last check</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {adapters.map((adapter) => {
                const key = String(adapter.adapter_key ?? adapter.adapterKey ?? "");
                const enabled = adapter.isEnabled ?? adapter.is_enabled ?? false;
                const isDefault = adapter.isDefault ?? adapter.is_default ?? false;
                const env = adapter.envStatus;
                const envConfigured = adapter.envConfigured ?? adapter.env_configured ?? env?.configured === true;
                const health = String(adapter.healthStatus ?? adapter.health_status ?? "unknown");
                const busyKey = busy?.startsWith(`${key}:`);
                return (
                  <tr key={key}>
                    <td>
                      <Link href={`/admin/deployment/sandbox-providers/${encodeURIComponent(key)}`} className="cell-main">{text(adapter.displayName ?? adapter.display_name ?? key)}</Link>
                      <div className="cell-sub mono">{key} · {text(adapter.kind, "remote_vm")}</div>
                    </td>
                    <td>
                      <span className={`badge ${envConfigured ? "success" : "danger"}`}>{envConfigured ? "Configured ✅" : "Not configured ❌"}</span>
                      <div style={{ marginTop: 4, display: "grid", gap: 2 }}>
                        {(env?.vars ?? []).map((v) => (
                          <span key={v.name} className="mono" style={{ fontSize: 11 }}>{v.name}: {v.configured ? "✅" : "❌"}</span>
                        ))}
                      </div>
                      <div className="cell-sub">Secrets are never displayed from .env.</div>
                    </td>
                    <td><span className={`badge ${health === "healthy" ? "success" : health === "degraded" ? "warn" : health === "down" ? "danger" : ""}`}>{health}</span></td>
                    <td><span className={`badge ${enabled ? "success" : "warn"}`}>{enabled ? "enabled" : "disabled"}</span></td>
                    <td>{isDefault ? <span className="badge success">default</span> : <span className="muted">-</span>}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{text(adapter.lastHealthCheckAt, "never")}<div style={{ marginTop: 4, display: "grid", gap: 2 }}>{((adapter as unknown as { recentEvents?: Array<Record<string, unknown>> }).recentEvents ?? []).slice(0, 4).map((event, index) => (<span key={String(event.id ?? index)}>{text(event.eventType, "event")}: {event.success ? "ok" : "failed"} {text(event.latencyMs, "-")}ms</span>))}</div></td>
                    <td>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busyKey} onClick={() => healthCheck(key)}>Run health check</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busyKey} onClick={() => provisionTest(key)}>Provision test</button>
                        {enabled ? (
                          <button type="button" className="btn btn-ghost btn-sm" disabled={busyKey} onClick={() => mutate(key, "disable", `disable ${key}`)}>Disable</button>
                        ) : (
                          <button type="button" className="btn btn-primary btn-sm" disabled={busyKey || !envConfigured} title={!envConfigured ? "Missing required environment variables" : undefined} onClick={() => mutate(key, "enable", `enable ${key}`)}>Enable</button>
                        )}
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busyKey || !enabled || health !== "healthy" || isDefault} onClick={() => mutate(key, "set_default", `set ${key} as default`)}>Set default</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {adapters.length === 0 && <tr><td colSpan={7} className="muted">No sandbox adapters seeded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
