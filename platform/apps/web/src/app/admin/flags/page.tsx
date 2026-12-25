import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { AdminFlags } from "@/components/admin/AdminFlags";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Feature flags" };

export default async function AdminFlagsPage() {
  await requirePlatformAdminPage();
  const flags = await getStore().listFeatureFlags();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Feature flags</h1>
          <p>Runtime kill switches for deployments, MCP, external AI models and maintenance mode. Toggles apply on the next request, with no deploy needed, and every change is audited.</p>
        </div>
      </div>
      <AdminFlags flags={flags} />
    </>
  );
}
