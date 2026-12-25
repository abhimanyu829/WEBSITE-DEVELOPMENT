import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listServersAdmin } from "@/features/production-upgrade/servers";
import { AdminDeploymentServers } from "@/components/admin/AdminDeploymentServers";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Drain Deployment Servers" };

export default async function AdminDrainDeploymentServersPage() {
  await requirePlatformAdminPage();
  const data = await listServersAdmin();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Drain &amp; Emergency Failover</h1>
          <p>Draining stops new deployments while allowing existing deployments to finish. Emergency failover is break-glass (elevated permission, MFA/dual approval record and reason).</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/servers">Back</Link>
      </div>
      <AdminDeploymentServers servers={data.servers} pools={data.pools} alerts={data.alerts} summary={data.summary} showCreate={false} />
    </>
  );
}
