import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { AdminDeploymentSimulate } from "@/components/admin/AdminDeploymentSimulate";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Simulate Deployment Routing" };

export default async function AdminDeploymentSimulatePage() {
  await requirePlatformAdminPage();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Simulate Deployment Routing</h1>
          <p>Dry-run the real routing engine (checklist → plan gate → health/capacity/size → algorithm) without mutating state.</p>
        </div>
      </div>
      <AdminDeploymentSimulate />
    </>
  );
}
