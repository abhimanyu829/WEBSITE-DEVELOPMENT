import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailCategoriesAdmin } from "@/features/email/service";
import { TemplateCreateForm } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · New email template" };

export default async function AdminEmailTemplateNewPage() {
  await requirePlatformAdminForEmailPage("email.template.edit");
  const categories = await listEmailCategoriesAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>New email template</h1><p>Create a draft template and version 1. Preview and test it before approval.</p></div><Link href="/admin/email/templates" className="btn btn-ghost btn-sm">All templates</Link></div>
      <TemplateCreateForm categories={categories} />
    </>
  );
}
