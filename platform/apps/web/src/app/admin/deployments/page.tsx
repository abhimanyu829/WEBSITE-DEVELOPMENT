import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listAdminDeployments } from "@/features/admin/control";
import { AdminDeployments } from "@/components/admin/AdminDeployments";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Deployments" };

export default async function AdminDeploymentsPage() {
  await requirePlatformAdminPage();
  const data = await listAdminDeployments();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Deployments</h1>
          <p>Deployment revisions across workspaces, suspension controls for abuse or incidents, rollbacks and incidents.</p>
        </div>
      </div>
      <AdminDeployments deployments={data.deployments} suspensions={data.suspensions} rollbacks={data.rollbacks} incidents={data.incidents} />
    </>
  );
}
