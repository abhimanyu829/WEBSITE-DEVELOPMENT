import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailTemplatesAdmin } from "@/features/email/service";
import { TestSendPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Test email" };

export default async function AdminEmailTestPage() {
  await requirePlatformAdminForEmailPage("email.test.send");
  const templates = await listEmailTemplatesAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Send test email</h1><p>Send a real test through the outbox using the active or selected template version. Confirmation is required and every test send is audited.</p></div></div>
      <TestSendPanel templates={templates} />
    </>
  );
}
