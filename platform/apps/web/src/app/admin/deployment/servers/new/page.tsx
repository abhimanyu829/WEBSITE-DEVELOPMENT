import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listServersAdmin } from "@/features/production-upgrade/servers";
import { AdminDeploymentServers } from "@/components/admin/AdminDeploymentServers";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Add Deployment Server" };

export default async function AdminNewDeploymentServerPage() {
  await requirePlatformAdminPage();
  const data = await listServersAdmin();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Add Deployment Server</h1>
          <p>Register a self-hosted edge server. The origin URL is allowlisted for Cloudflare Tunnel routing and the optional health-check URL is SSRF validated.</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/servers">Back</Link>
      </div>
      <AdminDeploymentServers servers={data.servers} pools={data.pools} alerts={data.alerts} summary={data.summary} showCreate />
    </>
  );
}
