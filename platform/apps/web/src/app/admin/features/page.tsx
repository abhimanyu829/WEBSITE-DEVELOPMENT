import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listFeatureControls } from "@/features/admin/control";
import { AdminFeatures } from "@/components/admin/AdminFeatures";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Features" };

export default async function AdminFeaturesPage() {
  await requirePlatformAdminPage();
  const controls = await listFeatureControls();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Feature controls</h1>
          <p>Definitions, plan policies, rollouts, workspace and user overrides, snapshots and a simulator that calls the exact production policy evaluator. Destructive changes need elevated admin permission and a reason.</p>
        </div>
      </div>
      <AdminFeatures
        definitions={controls.definitions}
        policies={controls.policies}
        rollouts={controls.rollouts}
        workspaceOverrides={controls.workspaceOverrides}
        userOverrides={controls.userOverrides}
        versions={controls.versions}
        logs={controls.logs}
      />
    </>
  );
}
