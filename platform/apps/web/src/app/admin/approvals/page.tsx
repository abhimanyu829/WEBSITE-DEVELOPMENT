import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listApprovalRequests } from "@/features/admin/finance";
import { listPendingAdminChangesets } from "@/features/agent/changesets";
import { AdminApprovals } from "@/components/admin/AdminApprovals";
import { AdminChangesetApprovals } from "@/components/admin/AdminSecurityPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Approvals" };

export default async function AdminApprovalsPage() {
  await requirePlatformAdminPage();
  const [approvals, changesets] = await Promise.all([listApprovalRequests(), listPendingAdminChangesets()]);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Approvals</h1>
          <p>Two-person approvals for sensitive interventions. The requester cannot decide their own request.</p>
        </div>
      </div>
      <AdminApprovals approvals={approvals} />
      <div style={{ marginTop: 18 }}>
        <AdminChangesetApprovals initial={changesets as unknown as Array<Record<string, unknown>>} />
      </div>
    </>
  );
}
