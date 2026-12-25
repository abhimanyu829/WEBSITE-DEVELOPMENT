import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { TerminalPolicyActions } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { TerminalProfileForm } from "@/components/admin/AdminAgentControls";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Terminal policy profile" };

export default async function AdminTerminalPolicyDetailPage({ params }: { params: Promise<{ profileId: string }> }) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("agent.terminal_policy.manage");
  const { profileId } = await params;
  const profile = await getStore().getOne<Record<string, unknown>>("terminal_execution_profiles", { id: profileId });
  if (!profile) return <div className="alert error">Terminal profile not found.</div>;
  const assignments = ((profile.metadata as Record<string, unknown> | undefined)?.assignments ?? null) as { plans?: string[]; users?: string[]; projects?: string[]; exceptions?: string[]; block?: boolean } | null;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="admin-head"><div><h1>Edit terminal profile: {String(profile.name)}</h1><p><Link href="/admin/agents/terminal-policies" style={{ textDecoration: "underline" }}>Back to terminal policies</Link> · version {String(profile.version ?? 1)}</p></div></div>
      <TerminalProfileForm profile={profile} />
      <TerminalPolicyActions profileId={profileId} profileKey={String(profile.key)} assignments={assignments} />
    </div>
  );
}
