import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listServersAdmin } from "@/features/production-upgrade/servers";
import { AdminDeploymentServers } from "@/components/admin/AdminDeploymentServers";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Load Balancing" };

export default async function AdminLoadBalancingPage() {
  await requirePlatformAdminPage();
  const data = await listServersAdmin();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Load Balancing</h1>
          <p>Explicit algorithms: least_load, least_connections, weighted_round_robin and affinity. Healthy non-maintenance servers with capacity are scored; full servers are never overflowed (CAPACITY_EXHAUSTED).</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link className="btn btn-ghost btn-sm" href="/admin/deployment/load-balancing/decisions">Decision log</Link>
          <Link className="btn btn-ghost btn-sm" href="/admin/deployment/servers">Manage servers</Link>
        </div>
      </div>
      <AdminDeploymentServers servers={data.servers} pools={data.pools} alerts={data.alerts} summary={data.summary} showCreate={false} />
    </>
  );
}
