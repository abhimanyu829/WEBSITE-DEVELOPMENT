import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getAutomationRuleAdmin, listAutomationRulesAdmin, listEmailTemplatesAdmin } from "@/features/email/service";
import { AutomationPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Edit automation rule" };
type Props = { params: Promise<{ ruleId: string }> };

export default async function AdminEmailAutomationDetailPage({ params }: Props) {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const { ruleId } = await params;
  const data = await getAutomationRuleAdmin(ruleId);
  const [rules, templates] = await Promise.all([listAutomationRulesAdmin(), listEmailTemplatesAdmin()]);
  const rule = data.rule as Record<string, unknown>;
  return (
    <>
      <div className="admin-head"><div><h1>Edit automation rule</h1><p>Update trigger, conditions and actions, inspect runs, or run a dry-run test against sample context.</p></div></div>
      <AutomationPanel rules={rules} templates={templates} selectedRule={rule} />
    </>
  );
}
