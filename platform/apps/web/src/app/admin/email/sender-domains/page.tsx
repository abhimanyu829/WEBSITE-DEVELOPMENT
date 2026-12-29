import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailProvidersAdmin, listSenderDomainsAdmin } from "@/features/email/service";
import { SenderDomainsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Sender domains" };

export default async function AdminEmailSenderDomainsPage() {
  await requirePlatformAdminForEmailPage("email.provider.manage");
  const [domains, providers] = await Promise.all([listSenderDomainsAdmin(), listEmailProvidersAdmin()]);
  return (
    <>
      <div className="admin-head"><div><h1>Sender domains</h1><p>SPF, DKIM and DMARC verification. Sending from an unverified domain is blocked. The DNS poller re-checks pending domains automatically.</p></div></div>
      <SenderDomainsPanel initial={domains} providers={providers} />
    </>
  );
}
