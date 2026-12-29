import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailAnalyticsAdmin } from "@/features/email/service";
import { AnalyticsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email opens" };

export default async function AdminEmailOpensPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const initial = await getEmailAnalyticsAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Open tracking</h1><p>Signed 1×1 pixel open metrics. Tracking is opt-in per category and never enabled for admin alerts.</p></div></div>
      <AnalyticsPanel initial={initial} mode="opens" />
    </>
  );
}
