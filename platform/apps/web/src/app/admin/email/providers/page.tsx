import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailProvidersAdmin } from "@/features/email/service";
import { ProvidersPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email providers" };

export default async function AdminEmailProvidersPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const providers = await listEmailProvidersAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Email providers</h1><p>Resend, SendGrid, Postmark and Amazon SES configuration. Env presence is shown as ✅/❌ only — secret values are never returned to the browser. Provider changes require an audited reason.</p></div></div>
      <ProvidersPanel providers={providers} />
    </>
  );
}
