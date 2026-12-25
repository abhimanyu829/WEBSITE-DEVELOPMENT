import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { TerminalProfileForm } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - New terminal policy profile" };

export default async function AdminSecurityPolicyNewPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("agent.terminal_policy.manage");
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="admin-head">
        <div><h1>New terminal policy profile</h1><p><Link href="/admin/security/policies" style={{ textDecoration: "underline" }}>Back to policies</Link>. Profiles use an allowlist of executables and operations; arbitrary shell strings are never accepted.</p></div>
      </div>
      <TerminalProfileForm profile={null} isNew />
    </div>
  );
}
