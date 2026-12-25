import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { listAdminSkillsRegistry } from "@/features/phase36/admin-services";
import { AdminSkillsRegistry } from "@/components/admin/AdminSkillsRegistry";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Skills registry" };

export default async function AdminSkillsPage() {
  await requirePlatformAdminPage();
  const auth = await requireSecurityPagePermission("security.policy.manage");
  const result = await listAdminSkillsRegistry(auth);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Skills registry</h1>
          <p>Admin-controlled versioned skills: draft → in_review → approved. <code>skill.approve</code> is separate from <code>skill.edit</code>; the current version stays null until approval, drafts are never served, and the SHA-256 manifest hash is verified before every load.</p>
        </div>
      </div>
      <AdminSkillsRegistry
        skills={(result.skills ?? []) as Array<Record<string, unknown>>}
        events={(result.events ?? []) as Array<Record<string, unknown>>}
      />
    </>
  );
}
