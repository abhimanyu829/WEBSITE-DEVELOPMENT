import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { isProviderConfigured, providerKeyName } from "@getlayers/ai";
import { getStore } from "@getlayers/db";
import { MODEL_PROVIDERS } from "@getlayers/shared";
import { AdminModels, type CustomProviderSummary } from "@/components/admin/AdminModels";
import { listCustomProvidersAdmin } from "@/features/custom-providers/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · AI models" };

export default async function AdminModelsPage() {
  await requirePlatformAdminPage();
  const [models, customData] = await Promise.all([
    getStore().listModelConfigs(true),
    listCustomProvidersAdmin().catch(() => ({ providers: [], envCatalog: [] })),
  ]);
  const customProviders: CustomProviderSummary[] = customData.providers.map((row) => {
    const modelsAvailable = Array.isArray(row.modelsAvailable) ? (row.modelsAvailable as unknown[]).map(String) : [];
    const key = String(row.providerKey ?? row.provider_key ?? "");
    return {
      providerKey: key,
      displayName: String(row.displayName ?? row.display_name ?? key),
      providerType: String(row.providerType ?? row.provider_type ?? "openai_compatible"),
      baseUrl: String(row.baseUrl ?? row.base_url ?? ""),
      isEnabled: row.isEnabled === true || row.is_enabled === true,
      envConfigured: row.envConfigured === true || row.hasStoredKey === true,
      healthStatus: String(row.healthStatus ?? row.health_status ?? "unknown"),
      defaultModelId: typeof row.defaultModelId === "string" ? row.defaultModelId : typeof row.default_model_id === "string" ? row.default_model_id : null,
      modelsCount: typeof row.modelsCount === "number" ? row.modelsCount : modelsAvailable.length,
      modelsSample: modelsAvailable.slice(0, 6),
    };
  });
  const enabledBuiltIn = models.filter((m) => m.is_enabled).length;
  const enabledCustomModelCount = customProviders
    .filter((provider) => provider.isEnabled)
    .reduce((sum, provider) => sum + provider.modelsCount, 0);
  const providerStatus = Object.fromEntries(
    MODEL_PROVIDERS.map((provider) => [
      provider,
      { configured: isProviderConfigured(provider), envKey: provider === "getlayers" ? "Built-in" : providerKeyName(provider) || "API key" },
    ]),
  );
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>AI models</h1>
          <p>You decide exactly which models users can reach. Enable or disable any model, restrict it to plans, cap tokens per run, rate-limit calls per workspace and add extra system instructions. Disabled or unavailable models fail with a clear error and never silently fall back.</p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Link href="/admin/models/providers" className="btn btn-ghost btn-sm">Custom providers</Link>
          <Link href="/admin/models/routing" className="btn btn-primary btn-sm">Per-task model routing &amp; privacy</Link>
          <span className="badge info" style={{ height: 32, padding: "0 13px" }}>
            {enabledBuiltIn + enabledCustomModelCount} enabled · {models.length} built-in · {customProviders.length} custom {customProviders.length === 1 ? "provider" : "providers"}
          </span>
        </div>
      </div>
      <AdminModels models={models} providerStatus={providerStatus} customProviders={customProviders} />
    </>
  );
}
