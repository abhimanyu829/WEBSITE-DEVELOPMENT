import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { getSecurityGraphOverview } from "@/features/phase36/graph-service";
import { AdminGraphRuns } from "@/components/admin/AdminGraphRuns";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security graph runs" };

export default async function AdminSecurityGraphRunsPage() {
  await requirePlatformAdminPage();
  const auth = await requireSecurityPagePermission("security.session.inspect");
  const overview = await getSecurityGraphOverview(auth);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Graph runs</h1>
          <p>Active multi-agent graph threads, Postgres-backed checkpoint count, pending HITL interrupt queue and backend policy denials per agent. Terminating a thread confirms <code>graph_thread_terminated</code> propagation within the 5s SLA, marks checkpoints terminated and revokes task tokens.</p>
        </div>
      </div>
      <AdminGraphRuns initial={overview as unknown as Parameters<typeof AdminGraphRuns>[0]["initial"]} />
    </>
  );
}
