import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { listSystemSettings } from "@/features/admin/finance";
import { AdminSettings } from "@/components/admin/AdminSettings";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Settings" };

export default async function AdminSettingsPage() {
  await requirePlatformAdminPage();
  const [settings, publicSettings, impersonations] = await Promise.all([
    listSystemSettings(true),
    listSystemSettings(false),
    getStore().list<Record<string, unknown>>("admin_impersonation_sessions", {}, { orderBy: "created_at", ascending: false, limit: 50 }),
  ]);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Platform settings</h1>
          <p>System configuration and support-access audit records. Writes require elevated permission and a reason.</p>
        </div>
      </div>
      <AdminSettings settings={settings} publicSettings={publicSettings} impersonations={impersonations} />
    </>
  );
}
