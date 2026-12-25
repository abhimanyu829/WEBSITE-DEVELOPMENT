import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { listCustomProvidersAdmin } from "@/features/custom-providers/admin";
import { listPlanPolicies } from "@getlayers/custom-model-providers";
import { CustomProviderPlanPolicies } from "@/components/admin/CustomProviderPlanPolicies";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Custom provider plan policies" };

export default async function CustomProviderPlanPoliciesPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("model.provider.manage");
  const data = await listCustomProvidersAdmin();
  const providers = data.providers as Array<Record<string, unknown>>;
  const rows = [] as Array<{ providerKey: string; displayName: string; policies: Record<string, { is_allowed?: boolean; max_requests_per_month?: number | null; max_tokens_per_request?: number | null; allowed_model_ids?: string[] }> }>;
  for (const provider of providers) {
    const providerKey = String(provider.providerKey ?? provider.provider_key ?? "");
    if (!providerKey) continue;
    const policies = await listPlanPolicies(providerKey);
    rows.push({
      providerKey,
      displayName: String(provider.displayName ?? provider.display_name ?? providerKey),
      policies: Object.fromEntries(policies.map((policy) => [policy.plan_key, {
        is_allowed: policy.is_allowed,
        max_requests_per_month: policy.max_requests_per_month ?? null,
        max_tokens_per_request: policy.max_tokens_per_request ?? null,
        allowed_model_ids: policy.allowed_model_ids ?? [],
      }])),
    });
  }
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Custom provider plan policies</h1>
          <p>Gate each custom provider by plan (Free, Starter, Pro, Plus, Enterprise) with optional monthly request limits, per-request token limits and allowed model IDs.</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link href="/admin/models/providers" className="btn btn-ghost btn-sm">Providers</Link>
          <Link href="/admin/models/providers/health" className="btn btn-ghost btn-sm">Health</Link>
        </div>
      </div>
      <CustomProviderPlanPolicies rows={rows} />
    </>
  );
}
