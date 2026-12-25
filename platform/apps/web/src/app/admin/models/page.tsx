import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { isProviderConfigured, providerKeyName } from "@getlayers/ai";
import { getStore } from "@getlayers/db";
import { MODEL_PROVIDERS } from "@getlayers/shared";
import { AdminModels } from "@/components/admin/AdminModels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · AI models" };

export default async function AdminModelsPage() {
  await requirePlatformAdminPage();
  const models = await getStore().listModelConfigs(true);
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
          <Link href="/admin/models/routing" className="btn btn-primary btn-sm">Per-task model routing &amp; privacy</Link>
          <span className="badge info" style={{ height: 32, padding: "0 13px" }}>
            {models.filter((m) => m.is_enabled).length} enabled · {models.length} configured
          </span>
        </div>
      </div>
      <AdminModels models={models} providerStatus={providerStatus} />
    </>
  );
}
