import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listDeploymentTargetsAdmin } from "@/features/production-upgrade/targets";
import { AdminDeploymentTargets } from "@/components/admin/AdminDeploymentTargets";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Deployment Targets" };

export default async function AdminDeploymentTargetsPage() {
  await requirePlatformAdminPage();
  const data = await listDeploymentTargetsAdmin();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Deployment Targets</h1>
          <p>Control whether sites deploy to remote VM-isolated sandboxes and/or the self-hosted server pool. Both may be ticked; plan gating and target health decide per deployment.</p>
        </div>
      </div>
      <AdminDeploymentTargets
        items={data.items as Array<{ key: string; label: string; description: string; enabled: boolean; priority: number; available: boolean; healthBadge: string; disabledReason: string | null; checkboxDisabled: boolean }>}
        planMatrix={data.planMatrix as Array<{ featureKey: string; plans: Array<{ plan: string; enabled: boolean }> }>}
        availability={data.availability as Record<string, unknown>}
      />
    </>
  );
}
