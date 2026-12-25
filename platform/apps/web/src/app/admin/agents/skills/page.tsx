import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { listAgentSkills } from "@/features/skills/grants";
import { AdminSkillsPanel } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Agent skills" };

export default async function AdminSkillsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.policy.manage");
  await ensureAgentSeed();
  const [skills, pending] = await Promise.all([listAgentSkills(), getStore().list<Record<string, unknown>>("agent_skills", { status: "pending" }, { limit: 100 })]);
  return (
    <>
      <div className="admin-head"><div><h1>Agent skills</h1><p>Built-in and administrator-approved skills with versioned manifests, integrity hashes, permissions and dependencies. Pending skills are never executable. <Link href="/admin/agents/skills/pending" style={{ textDecoration: "underline" }}>Pending approval queue</Link></p></div></div>
      <AdminSkillsPanel skills={skills} pending={pending} canManage />
    </>
  );
}
