import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailPreferencesAdmin } from "@/features/email/service";
import { PreferencesAdminPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email preferences" };

export default async function AdminEmailPreferencesPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const initial = await listEmailPreferencesAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Email preferences</h1><p>User preference defaults and current workspace member opt-in state. Transactional and security emails cannot be disabled.</p></div></div>
      <PreferencesAdminPanel initial={initial} />
    </>
  );
}
