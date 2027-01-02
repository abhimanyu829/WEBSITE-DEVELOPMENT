import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { requirePlatformAdminPage } from "@/lib/auth";
import { deduplicateTemplateProjects } from "@/lib/projects/dedupe";
import { AdminEditorSettings } from "@/components/admin/AdminEditorSettings";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Editor Settings" };

export default async function AdminEditorSettingsPage() {
  const auth = await requirePlatformAdminPage();
  const projects = await getStore().listProjects(auth.orgId, false);
  const uniqueActive = deduplicateTemplateProjects(
    projects.filter((project) => project.status !== "archived" && !project.archived_at),
  ).map((project) => ({
    id: project.id,
    name: project.name,
    status: project.status,
  }));

  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Editor settings</h1>
          <p>Centralized access to the ABHIBHIDEV editor Settings &amp; more menu relocated from the editor sidebar.</p>
        </div>
      </div>
      <AdminEditorSettings projects={uniqueActive} />
    </>
  );
}

