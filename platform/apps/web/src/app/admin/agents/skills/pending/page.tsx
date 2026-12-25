import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { listAgentSkills } from "@/features/skills/grants";
import { AdminSkillsPanel } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Skills approval queue" };

export default async function AdminSkillsPendingPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.policy.manage");
  await ensureAgentSeed();
  const [skills, pending] = await Promise.all([listAgentSkills(), getStore().list<Record<string, unknown>>("agent_skills", { status: "pending" }, { limit: 100 })]);
  return (
    <>
      <div className="admin-head"><div><h1>Skills approval queue</h1><p>Review pending skill manifests before approval. Every decision is audited and manifest integrity is verified before a skill can be approved.</p></div></div>
      <AdminSkillsPanel skills={skills} pending={pending} canManage />
    </>
  );
}
