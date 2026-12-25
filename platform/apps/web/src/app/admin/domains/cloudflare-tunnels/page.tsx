import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listTunnelsAdmin } from "@/features/production-upgrade/tunnels";
import { AdminCloudflareTunnels } from "@/components/admin/AdminCloudflareTunnels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Cloudflare Tunnels" };

export default async function AdminCloudflareTunnelsPage() {
  await requirePlatformAdminPage();
  const data = await listTunnelsAdmin();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Cloudflare Tunnels</h1>
          <p>Zero Trust tunnel routing for {`{slug}.abhibhideveloper.tech`}. Origin IPs are never exposed in DNS; routes are restricted to allowlisted origins (SSRF prevention) and tokens are stored only as hashes.</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/domains/subdomains">Subdomains</Link>
      </div>
      <AdminCloudflareTunnels
        tunnels={data.tunnels}
        routes={data.routes}
        dnsRecords={data.dnsRecords}
        envPresence={data.envPresence}
        summary={data.summary}
      />
    </>
  );
}
