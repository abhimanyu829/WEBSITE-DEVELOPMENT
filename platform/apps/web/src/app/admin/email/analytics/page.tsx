import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailAnalyticsAdmin } from "@/features/email/service";
import { AnalyticsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email analytics" };

export default async function AdminEmailAnalyticsPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const initial = await getEmailAnalyticsAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Email analytics</h1><p>Sent, delivered, bounced, complained, opened and clicked per day, category and provider, with queue depth, DLQ count and recent failures.</p></div></div>
      <AnalyticsPanel initial={initial} />
    </>
  );
}
