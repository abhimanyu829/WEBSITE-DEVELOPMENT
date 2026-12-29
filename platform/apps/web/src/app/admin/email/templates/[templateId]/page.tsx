import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailTemplateAdmin } from "@/features/email/service";
import { TemplateEditor } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Edit email template" };
type Props = { params: Promise<{ templateId: string }> };

export default async function AdminEmailTemplateDetailPage({ params }: Props) {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const { templateId } = await params;
  const data = await getEmailTemplateAdmin(templateId);
  return (
    <>
      <div className="admin-head"><div><h1>Template editor</h1><p>Edit metadata, create a new version, preview desktop/mobile/dark mode, test send with confirmation, and approve to go live.</p></div><Link href="/admin/email/templates" className="btn btn-ghost btn-sm">All templates</Link></div>
      <TemplateEditor
        template={data.template as Record<string, unknown>}
        versions={(data.versions as Array<Record<string, unknown>>) ?? []}
        categories={(data.categories as Array<Record<string, unknown>>) ?? []}
        sampleVariables={(data.sampleVariables as Record<string, string>) ?? {}}
        availableVariables={(data.availableVariables as string[]) ?? []}
      />
    </>
  );
}
