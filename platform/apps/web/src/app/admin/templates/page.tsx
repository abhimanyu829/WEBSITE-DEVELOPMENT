import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { AdminTemplates } from "@/components/admin/AdminTemplates";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Templates" };

export default async function AdminTemplatesPage() {
  await requirePlatformAdminPage();
  const templates = await getStore().listTemplates();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Templates</h1>
          <p>Upload website UIs, verify them in a sandbox, publish to the library and control which plan can remix each one. Clicking a published template in the library forks it straight into the AI Studio.</p>
        </div>
        <span className="badge info" style={{ height: 32, padding: "0 13px" }}>{templates.length} templates · {templates.filter((t) => t.is_published).length} live</span>
      </div>
      <AdminTemplates templates={templates} />
    </>
  );
}
