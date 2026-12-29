import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailAnalyticsAdmin } from "@/features/email/service";
import { AnalyticsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email deliverability" };

export default async function AdminEmailDeliverabilityPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const initial = await getEmailAnalyticsAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Deliverability</h1><p>Deliverability score, provider health and bounce/complaint rates across categories.</p></div></div>
      <AnalyticsPanel initial={initial} mode="deliverability" />
    </>
  );
}
