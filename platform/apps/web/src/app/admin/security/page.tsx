import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { SecurityOverviewContent } from "@/components/admin/SecurityOverviewPage";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security operations centre" };

export default async function AdminSecurityPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  return <SecurityOverviewContent />;
}
