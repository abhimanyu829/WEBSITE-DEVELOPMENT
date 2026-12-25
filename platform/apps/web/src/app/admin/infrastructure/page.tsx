import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getAdminInfrastructure } from "@/features/admin/control";
import { AdminInfrastructure } from "@/components/admin/AdminInfrastructure";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Infrastructure" };

export default async function AdminInfrastructurePage() {
  await requirePlatformAdminPage();
  const data = await getAdminInfrastructure();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Infrastructure</h1>
          <p>Deployment providers, server pools, servers, capacity, alerts and incidents. Maintenance and alert changes require elevated permission and a reason.</p>
        </div>
      </div>
      <AdminInfrastructure
        providers={data.providers}
        pools={data.pools}
        servers={data.servers}
        regions={data.regions}
        capacity={data.capacity}
        alerts={data.alerts}
        incidents={data.incidents}
        suspensions={data.suspensions}
      />
    </>
  );
}
