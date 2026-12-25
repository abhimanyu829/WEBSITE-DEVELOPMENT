import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { AdminOrgs, type AdminOrgItem } from "@/components/admin/AdminOrgs";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Organizations" };

export default async function AdminOrgsPage() {
  await requirePlatformAdminPage();
  const store = getStore();
  const [orgs, projects, members, deployments] = await Promise.all([
    store.listOrgs(),
    store.listAllProjects(),
    store.list("organization_members", {}),
    store.list("deployments", {}),
  ]);
  const items: AdminOrgItem[] = orgs.map((org) => ({
    ...org,
    projectCount: projects.filter((p) => p.org_id === org.id).length,
    memberCount: members.filter((m) => m.org_id === org.id).length,
    deploymentCount: deployments.filter((d) => d.org_id === org.id).length,
  }));
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Organizations</h1>
          <p>Inspect every workspace, grant or change a plan with an audited override, and suspend abusive accounts. Suspension blocks AI edits, deployments, MCP calls and new projects instantly.</p>
        </div>
        <span className="badge info" style={{ height: 32, padding: "0 13px" }}>{orgs.length} workspace{orgs.length === 1 ? "" : "s"}</span>
      </div>
      <AdminOrgs orgs={items} />
    </>
  );
}
