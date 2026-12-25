import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listMaintenanceWindows } from "@/features/admin/finance";
import { AdminMaintenance } from "@/components/admin/AdminMaintenance";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Maintenance" };

export default async function AdminMaintenancePage() {
  await requirePlatformAdminPage();
  const windows = await listMaintenanceWindows();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Maintenance windows</h1>
          <p>Schedule maintenance windows that pause new deployment builds. Scheduling and cancellation require elevated permission and reasons.</p>
        </div>
      </div>
      <AdminMaintenance windows={windows} />
    </>
  );
}
