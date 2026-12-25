import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { listAdminAgents } from "@/features/phase36/graph-service";
import { AdminAgentsRegistry } from "@/components/admin/AdminAgentsRegistry";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Agent registry" };

export default async function AdminAgentsPage() {
  await requirePlatformAdminPage();
  const auth = await requireSecurityPagePermission("security.policy.manage");
  const agents = await listAdminAgents(auth);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Agent registry</h1>
          <p>14 registered agent graphs with isolated child threads; only the supervisor routes subtasks and speaks to the user. Edits create immutable entries in <code>agent_versions</code>, and running sessions keep their previous version.</p>
        </div>
      </div>
      <AdminAgentsRegistry agents={agents as Array<Record<string, unknown>>} />
    </>
  );
}
