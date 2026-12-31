import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { listFeatureControls, listOrgSubscriptions, listPlanVersions } from "@/features/admin/control";
import { getLivePlanCatalog } from "@/features/plans/catalog";
import { AdminPlans } from "@/components/admin/AdminPlans";
import { AdminPlanCatalogEditor } from "@/components/admin/AdminPlanCatalogEditor";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Plans & policies" };

export default async function AdminPlansPage() {
  await requirePlatformAdminPage();
  const [plans, catalog, pricing, controls, subscriptions] = await Promise.all([
    listPlanVersions(),
    getLivePlanCatalog(),
    getStore().list<Record<string, unknown>>("plan_pricing_versions", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    listFeatureControls(),
    listOrgSubscriptions(),
  ]);
  void subscriptions;
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Plans & feature policies</h1>
          <p>Edit live /pricing cards, billing prices, feature bullets, versioned plan definitions, and per-plan feature policies. Every change is audited and applies immediately.</p>
        </div>
      </div>
      <div style={{ display: "grid", gap: 20 }}>
        <AdminPlanCatalogEditor initialPlans={catalog} />
        <AdminPlans plans={plans} pricing={pricing} definitions={controls.definitions} policies={controls.policies} />
      </div>
    </>
  );
}
