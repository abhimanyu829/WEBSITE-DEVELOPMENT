import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { AdminPricing } from "@/components/admin/AdminPricing";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Model pricing" };

export default async function AdminPricingPage() {
  await requirePlatformAdminPage();
  const store = getStore();
  const [pricing, models] = await Promise.all([
    store.list<Record<string, unknown>>("model_pricing_versions", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("ai_model_configs", {}, { orderBy: "name", ascending: true, limit: 100 }),
  ]);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Model pricing</h1>
          <p>Immutable pricing versions for AI models, used to estimate and charge credits.</p>
        </div>
      </div>
      <AdminPricing models={models} pricing={pricing} />
    </>
  );
}
