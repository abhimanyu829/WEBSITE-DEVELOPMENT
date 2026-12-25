import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { listFeatureControls, listOrgSubscriptions, listPlanVersions } from "@/features/admin/control";
import { AdminPlans } from "@/components/admin/AdminPlans";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Plans & policies" };

export default async function AdminPlansPage() {
  await requirePlatformAdminPage();
  const [plans, pricing, controls, subscriptions] = await Promise.all([
    listPlanVersions(),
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
          <p>Versioned plan definitions, per-plan feature policies and pricing history. Every change is audited and applies on the next request.</p>
        </div>
      </div>
      <AdminPlans plans={plans} pricing={pricing} definitions={controls.definitions} policies={controls.policies} />
    </>
  );
}
