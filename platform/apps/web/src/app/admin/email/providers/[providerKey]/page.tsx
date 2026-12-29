import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailProvidersAdmin } from "@/features/email/service";
import { ProvidersPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email provider" };
type Props = { params: Promise<{ providerKey: string }> };

export default async function AdminEmailProviderDetailPage({ params }: Props) {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const { providerKey } = await params;
  const providers = await listEmailProvidersAdmin();
  const provider = providers.find((entry) => String(entry.providerKey) === providerKey);
  if (!provider) notFound();
  return (
    <>
      <div className="admin-head"><div><h1>Provider configuration</h1><p>Configure provider health, default routing, domain verification and failover settings. Secret values are never returned.</p></div></div>
      <ProvidersPanel providers={[provider]} />
    </>
  );
}
