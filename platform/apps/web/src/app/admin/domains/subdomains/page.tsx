import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listAdminSubdomains } from "@/features/production-upgrade/subdomains";
import { AdminSubdomains } from "@/components/admin/AdminSubdomains";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Subdomains" };

export default async function AdminSubdomainsPage() {
  await requirePlatformAdminPage();
  const data = await listAdminSubdomains();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Subdomains</h1>
          <p>Fixed subdomains at {'{slug}.abhibhideveloper.tech'}. Free tier is locked for self-service; admin changes require domains.subdomain.manage, elevated permission, a reason and break-glass approval for locked rows.</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/domains/cloudflare-tunnels">Cloudflare Tunnels</Link>
      </div>
      <AdminSubdomains subdomains={data.subdomains} events={data.events} />
    </>
  );
}
