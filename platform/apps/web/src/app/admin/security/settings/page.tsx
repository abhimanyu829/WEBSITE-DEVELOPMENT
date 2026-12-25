import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getSecurityPolicyView } from "@/features/security/security";
import { AdminSecuritySettings } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security settings" };

export default async function AdminSecuritySettingsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.policy.manage");
  const view = await getSecurityPolicyView();
  return (
    <>
      <div className="admin-head"><div><h1>Security policy settings</h1><p>Risk thresholds, response rules and security policy settings. Changes take effect for the next event without restart and are audited with reasons.</p></div></div>
      <AdminSecuritySettings initialView={view} />
    </>
  );
}
