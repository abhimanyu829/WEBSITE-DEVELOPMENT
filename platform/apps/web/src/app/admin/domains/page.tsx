import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listAdminDomains } from "@/features/admin/control";
import { AdminDomains } from "@/components/admin/AdminDomains";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Domains" };

export default async function AdminDomainsPage() {
  await requirePlatformAdminPage();
  const data = await listAdminDomains();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Domains</h1>
          <p>Registrars, registered and custom domains, registrations and SSL certificates. All statuses are computed from real provider state.</p>
        </div>
      </div>
      <AdminDomains
        registeredDomains={data.registeredDomains}
        customDomains={data.customDomains}
        registrars={data.registrars}
        registrations={data.registrations}
        certificates={data.certificates}
      />
    </>
  );
}
