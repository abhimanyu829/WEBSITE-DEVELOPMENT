import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailCategoriesAdmin } from "@/features/email/service";
import { RoutingPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email routing" };

export default async function AdminEmailRoutingPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const categories = await listEmailCategoriesAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Category routing &amp; failover</h1><p>Choose a preferred provider per category or let the router pick the default and fail over automatically to healthy enabled providers on transient errors.</p></div></div>
      <RoutingPanel categories={categories} />
    </>
  );
}
