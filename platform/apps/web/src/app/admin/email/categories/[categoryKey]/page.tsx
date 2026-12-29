import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailCategoriesAdmin } from "@/features/email/service";
import { CategoriesPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email category" };
type Props = { params: Promise<{ categoryKey: string }> };

export default async function AdminEmailCategoryDetailPage({ params }: Props) {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const { categoryKey } = await params;
  const categories = await listEmailCategoriesAdmin();
  if (!categories.some((category) => String(category.category_key) === categoryKey)) notFound();
  return (
    <>
      <div className="admin-head"><div><h1>Category configuration</h1><p>Configure sender addresses, provider routing, rate limits, opt-out policy, delay, deduplication and tracking.</p></div></div>
      <CategoriesPanel categories={categories} selectedKey={categoryKey} />
    </>
  );
}
