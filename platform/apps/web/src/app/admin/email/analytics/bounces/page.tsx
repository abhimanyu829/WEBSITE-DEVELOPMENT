import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailAnalyticsAdmin } from "@/features/email/service";
import { AnalyticsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email bounces" };

export default async function AdminEmailBouncesPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const initial = await getEmailAnalyticsAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Bounces &amp; complaints</h1><p>Hard bounces and complaints automatically suppress addresses; transactional mail remains allowed for complaints until a hard bounce.</p></div></div>
      <AnalyticsPanel initial={initial} mode="bounces" />
    </>
  );
}
