import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailComplianceAdmin } from "@/features/email/service";
import { CompliancePanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email compliance" };

export default async function AdminEmailCompliancePage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const initial = await getEmailComplianceAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Email compliance</h1><p>RFC 8058 one-click unsubscribe, List-Unsubscribe headers, CAN-SPAM physical address footer and GDPR tracking retention controls.</p></div></div>
      <CompliancePanel initial={initial} />
    </>
  );
}
