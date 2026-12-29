import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailTemplatesAdmin } from "@/features/email/service";
import { AutomationPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · New automation rule" };

export default async function AdminEmailAutomationNewPage() {
  await requirePlatformAdminForEmailPage("email.automation.manage");
  const templates = await listEmailTemplatesAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>New automation rule</h1><p>Build a rule with trigger event, condition JSON and action sequence.</p></div></div>
      <AutomationPanel rules={[]} templates={templates} />
    </>
  );
}
