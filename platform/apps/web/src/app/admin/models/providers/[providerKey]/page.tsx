import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { getCustomProviderAdmin } from "@/features/custom-providers/admin";
import { CustomProviderForm, type ProviderFormInitial } from "@/components/admin/CustomProviderForm";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ providerKey: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { providerKey } = await params;
  return { title: `Admin - Custom provider ${providerKey}` };
}

export default async function CustomModelProviderEditPage({ params }: Props) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("model.provider.manage");
  const { providerKey } = await params;
  const data = await getCustomProviderAdmin(providerKey).catch(() => null);
  if (!data) notFound();
  const p = data.provider as Record<string, unknown>;
  const initial: ProviderFormInitial = {
    providerKey: text(p.providerKey ?? p.provider_key),
    displayName: text(p.displayName ?? p.display_name),
    providerType: text(p.providerType ?? p.provider_type, "openai_compatible"),
    baseUrl: text(p.baseUrl ?? p.base_url),
    apiKeyEnvVar: text(p.apiKeyEnvVar ?? p.api_key_env_var),
    hasStoredKey: p.hasStoredKey === true,
    apiKeyLast4: typeof p.apiKeyLast4 === "string" ? p.apiKeyLast4 : null,
    customHeadersKeys: Array.isArray(p.customHeadersKeys) ? (p.customHeadersKeys as unknown[]).map(String) : [],
    modelMetadata: (p.modelMetadata && typeof p.modelMetadata === "object" ? (p.modelMetadata as ProviderFormInitial["modelMetadata"]) : {}) ?? {},
    defaultModelId: typeof (p.defaultModelId ?? p.default_model_id) === "string" ? String(p.defaultModelId ?? p.default_model_id) : "",
    modelsAvailable: Array.isArray(p.modelsAvailable) ? (p.modelsAvailable as unknown[]).map(String) : [],
    capabilities: (p.capabilities as ProviderFormInitial["capabilities"] | undefined) ?? {},
    isEnabled: p.isEnabled === true || p.is_enabled === true,
    isDefaultFallback: p.isDefaultFallback === true || p.is_default_fallback === true,
    timeoutMs: Number(p.timeoutMs ?? p.timeout_ms ?? 60000),
    maxRetries: Number(p.maxRetries ?? p.max_retries ?? 2),
    notes: typeof p.notes === "string" ? p.notes : "",
    envConfigured: p.envConfigured === true || p.env_configured === true,
  };
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>{initial.displayName || initial.providerKey}</h1>
          <p className="mono">{initial.providerKey} · {initial.hasStoredKey ? `vault key ••••${initial.apiKeyLast4 ?? "****"}` : initial.apiKeyEnvVar ? `env var ${initial.apiKeyEnvVar}` : "headers / no key"}</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link href="/admin/models/providers" className="btn btn-ghost btn-sm">Back</Link>
          <Link href={`/admin/models/providers/${encodeURIComponent(initial.providerKey)}/models`} className="btn btn-ghost btn-sm">Models</Link>
          <Link href="/admin/models/providers/plan-policies" className="btn btn-ghost btn-sm">Plan policies</Link>
        </div>
      </div>
      <div className="alert info" style={{ marginBottom: 16, fontSize: 12.5 }}>
        {initial.hasStoredKey
          ? `✅ Encrypted API key stored in vault (••••${initial.apiKeyLast4 ?? "****"}). The raw key is never returned or logged.`
          : initial.apiKeyEnvVar
            ? `API key env var: ${initial.apiKeyEnvVar} — status: ${initial.envConfigured ? "✅ Configured" : "❌ Not set in .env"}. You can also enter a key below to store it encrypted (no .env edit needed).`
            : initial.envConfigured
              ? "✅ Configured via encrypted custom auth headers."
              : "No API key stored yet. Enter one below (encrypted with AES-256-GCM at rest)."}
      </div>
      <CustomProviderForm mode="edit" initial={initial} />
      <section className="glass-card" style={{ marginTop: 18 }}>
        <h3>Recent health events</h3>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Event</th><th>Success</th><th>Latency</th><th>HTTP</th><th>Error code</th><th>At</th></tr></thead>
            <tbody>
              {data.recentHealthEvents.map((event) => (
                <tr key={String(event.id ?? event.created_at)}>
                  <td>{event.event_type}</td>
                  <td><span className={`badge ${event.success ? "success" : "danger"}`}>{event.success ? "ok" : "failed"}</span></td>
                  <td>{event.latency_ms ?? "-"} ms</td>
                  <td>{event.http_status ?? "-"}</td>
                  <td className="mono">{event.error_code ?? "-"}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{event.created_at ?? "-"}</td>
                </tr>
              ))}
              {data.recentHealthEvents.length === 0 && <tr><td colSpan={6} className="muted">No health or connection events yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
