import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailAnalyticsAdmin } from "@/features/email/service";
import { AnalyticsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email clicks" };

export default async function AdminEmailClicksPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const initial = await getEmailAnalyticsAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Click tracking</h1><p>Signed click redirect metrics. Clicks are recorded without IP addresses or user agents.</p></div></div>
      <AnalyticsPanel initial={initial} mode="clicks" />
    </>
  );
}
