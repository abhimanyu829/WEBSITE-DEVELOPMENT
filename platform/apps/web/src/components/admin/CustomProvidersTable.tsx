"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiRequest, text } from "@/lib/api-client";

type Row = Record<string, unknown>;

export function CustomProvidersTable({ providers, envCatalog }: { providers: Row[]; envCatalog: Array<{ name: string; configured: boolean }> }) {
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

  async function testConnection(key: string) {
    await call(`test:${key}`, async () => {
      const result = await apiRequest(`/api/admin/models/providers/${encodeURIComponent(key)}/test-connection`, { method: "POST", body: {} });
      return { ok: result.ok, error: result.error };
    }, `Connection test completed for ${key}.`);
  }

  async function toggleEnabled(row: Row) {
    const key = String(row.providerKey ?? row.provider_key);
    const current = row.isEnabled === true || row.is_enabled === true;
    await call(`toggle:${key}`, async () => {
      const result = await apiRequest(`/api/admin/models/providers/${encodeURIComponent(key)}`, { method: "PATCH", body: { isEnabled: !current } });
      return { ok: result.ok, error: result.error };
    }, `${key} ${current ? "disabled" : "enabled"}.`);
  }

  async function remove(row: Row) {
    const key = String(row.providerKey ?? row.provider_key);
    if (!window.confirm(`Delete custom provider ${key}? Its plan policies and usage events will be removed.`)) return;
    const reason = window.prompt("Reason for deleting this provider (audited)") ?? undefined;
    await call(`delete:${key}`, async () => {
      const result = await apiRequest(`/api/admin/models/providers/${encodeURIComponent(key)}`, { method: "DELETE", body: reason ? { reason } : {} });
      return { ok: result.ok, error: result.error };
    }, `${key} deleted.`);
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {envCatalog.map((item) => (
          <span key={item.name} className={`badge ${item.configured ? "success" : "warn"}`}>{item.name}: {item.configured ? "configured ✅" : "not set ❌"}</span>
        ))}
      </div>
      <div className="table-wrap glass-card">
        <table className="data-table" style={{ minWidth: 1100 }}>
          <thead>
            <tr><th>Provider</th><th>Base URL</th><th>API key env var</th><th>Models</th><th>Health</th><th>Enabled</th><th>Actions</th></tr>
          </thead>
          <tbody>
            {providers.map((row) => {
              const key = String(row.providerKey ?? row.provider_key);
              const configured = row.envConfigured === true;
              const enabled = row.isEnabled === true || row.is_enabled === true;
              const health = String(row.healthStatus ?? row.health_status ?? "unknown");
              return (
                <tr key={key}>
                  <td>
                    <Link href={`/admin/models/providers/${encodeURIComponent(key)}`} className="cell-main">{text(row.displayName ?? row.display_name ?? key)}</Link>
                    <div className="cell-sub mono">{key} · {text(row.providerType ?? row.provider_type, "openai_compatible")}</div>
                  </td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(row.baseUrl ?? row.base_url)}</td>
                  <td>
                    <div className="mono">{text(row.apiKeyEnvVar ?? row.api_key_env_var)}</div>
                    <span className={`badge ${configured ? "success" : "danger"}`}>{configured ? "configured ✅" : "not set ❌"}</span>
                  </td>
                  <td>{text(row.modelsCount, String((row.modelsAvailable as unknown[] | undefined)?.length ?? 0))}</td>
                  <td><span className={`badge ${health === "healthy" ? "success" : health === "degraded" ? "warn" : health === "down" ? "danger" : ""}`}>{health}</span></td>
                  <td><span className={`badge ${enabled ? "success" : "warn"}`}>{enabled ? "enabled" : "disabled"}</span></td>
                  <td>
                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      <Link href={`/admin/models/providers/${encodeURIComponent(key)}`} className="btn btn-ghost btn-sm">Edit</Link>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `test:${key}`} onClick={() => testConnection(key)}>Test connection</button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `toggle:${key}` || (!enabled && !configured)} onClick={() => toggleEnabled(row)}>{enabled ? "Disable" : "Enable"}</button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `delete:${key}`} onClick={() => remove(row)}>Delete</button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {providers.length === 0 && (
              <tr><td colSpan={7} className="muted">No custom model providers yet. Add an OpenAI-compatible provider such as Groq, Together AI, DeepSeek, xAI, Ollama or vLLM.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
