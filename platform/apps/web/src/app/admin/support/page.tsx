import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { AdminSupport } from "@/components/admin/AdminSupport";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Support tickets" };

export default async function AdminSupportPage() {
  await requirePlatformAdminPage();
  const store = getStore();
  const [tickets, orgs] = await Promise.all([store.listSupportTickets(undefined, 200), store.listOrgs()]);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Support tickets</h1>
          <p>Tickets submitted from user dashboards across all workspaces. Changing priority or status updates the ticket and writes an audit entry.</p>
        </div>
        <span className="badge info" style={{ height: 32, padding: "0 13px" }}>{tickets.filter((ticket) => ticket.status === "open").length} open · {tickets.length} total</span>
      </div>
      <AdminSupport tickets={tickets} orgNames={Object.fromEntries(orgs.map((org) => [org.id, org.name]))} />
    </>
  );
}
