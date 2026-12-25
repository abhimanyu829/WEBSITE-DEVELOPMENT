import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listAdminUsers, listOrgSubscriptions } from "@/features/admin/control";
import { AdminUsers } from "@/components/admin/AdminUsers";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Users & credits" };

export default async function AdminUsersPage() {
  await requirePlatformAdminPage();
  const [users, orgs] = await Promise.all([listAdminUsers(), listOrgSubscriptions()]);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Users & credits</h1>
          <p>Memberships, wallet balances and ledger interventions. Every credit mutation is appended and audited.</p>
        </div>
      </div>
      <AdminUsers users={users} orgs={orgs} />
    </>
  );
}
