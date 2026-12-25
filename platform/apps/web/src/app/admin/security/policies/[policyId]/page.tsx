import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { TerminalProfileForm } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Terminal policy profile" };

export default async function AdminSecurityPolicyDetailPage({ params }: { params: Promise<{ policyId: string }> }) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("agent.terminal_policy.manage");
  const { policyId } = await params;
  const profile = await getStore().getOne<Record<string, unknown>>("terminal_execution_profiles", { id: policyId });
  if (!profile) return <div className="alert error">Terminal policy profile not found.</div>;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="admin-head">
        <div><h1>Edit terminal profile: {String(profile.name)}</h1><p><Link href="/admin/security/policies" style={{ textDecoration: "underline" }}>Back to policies</Link>. Changes are audited and versioned; the next policy evaluation uses the new version.</p></div>
      </div>
      <TerminalProfileForm profile={profile} />
    </div>
  );
}
