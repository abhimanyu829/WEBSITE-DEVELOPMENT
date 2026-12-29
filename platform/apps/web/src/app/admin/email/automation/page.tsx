import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listAutomationRulesAdmin, listEmailTemplatesAdmin } from "@/features/email/service";
import { AutomationPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email automation" };

export default async function AdminEmailAutomationPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const [rules, templates] = await Promise.all([listAutomationRulesAdmin(), listEmailTemplatesAdmin()]);
  return (
    <>
      <div className="admin-head"><div><h1>Automation rules</h1><p>Admin-built event-driven sequences with SEND_TEMPLATE, WAIT, IF/ELSE, STOP, preference and rate-limit checks, plus dry-run testing.</p></div></div>
      <AutomationPanel rules={rules} templates={templates} />
    </>
  );
}
