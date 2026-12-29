import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailCategoriesAdmin } from "@/features/email/service";
import { CategoriesPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email categories" };

export default async function AdminEmailCategoriesPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const categories = await listEmailCategoriesAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Email categories</h1><p>Admin-editable sender identity, rate limits, opt-out policies, delays and deduplication windows for every email category.</p></div></div>
      <section className="glass-card"><CategoriesPanel categories={categories} /></section>
    </>
  );
}
