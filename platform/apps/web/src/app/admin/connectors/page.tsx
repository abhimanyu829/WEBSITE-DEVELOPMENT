import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getAdminConnectorOverview } from "@/features/admin/control";
import { AdminConnectors } from "@/components/admin/AdminConnectors";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Connectors" };

export default async function AdminConnectorsPage() {
  await requirePlatformAdminPage();
  const overview = await getAdminConnectorOverview();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Connectors</h1>
          <p>Provider catalog status, connection health and execution telemetry. Adapter-less providers remain coming soon regardless of stored status.</p>
        </div>
      </div>
      <AdminConnectors
        providers={overview.providers}
        connections={overview.connections}
        health={overview.health}
        jobs={overview.jobs}
        usage={overview.usage}
        configured={overview.configured}
        configuredProviders={overview.configuredProviders}
      />
    </>
  );
}
