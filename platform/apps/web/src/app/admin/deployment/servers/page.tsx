import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listServersAdmin } from "@/features/production-upgrade/servers";
import { AdminDeploymentServers } from "@/components/admin/AdminDeploymentServers";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Deployment Servers" };

export default async function AdminDeploymentServersPage() {
  await requirePlatformAdminPage();
  const data = await listServersAdmin();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Deployment Servers</h1>
          <p>Self-hosted deployment pool with explicit weights, capacity limits, health checks, draining and emergency failover. 5–10 servers can be balanced with four algorithms.</p>
        </div>
      </div>
      <AdminDeploymentServers
        servers={data.servers}
        pools={data.pools}
        alerts={data.alerts}
        summary={data.summary}
      />
    </>
  );
}
