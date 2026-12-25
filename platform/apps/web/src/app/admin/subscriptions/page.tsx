import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { listOrgSubscriptions, listPlanVersions } from "@/features/admin/control";
import { AdminSubscriptions } from "@/components/admin/AdminSubscriptions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Subscriptions" };

export default async function AdminSubscriptionsPage() {
  await requirePlatformAdminPage();
  const [subscriptions, plans] = await Promise.all([listOrgSubscriptions(), listPlanVersions()]);
  const planKeys = Array.from(new Set(plans.map((plan) => String(plan.plan_key)))).sort();
  void getStore;
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Subscriptions</h1>
          <p>Effective plan per workspace with version pinning. Assignments and override removals require elevated admin permission and a recorded reason.</p>
        </div>
      </div>
      <AdminSubscriptions subscriptions={subscriptions} planKeys={planKeys.length > 0 ? planKeys : ["free", "starter", "pro", "business", "enterprise"]} />
    </>
  );
}
