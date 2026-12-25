import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { SecurityOverviewContent } from "@/components/admin/SecurityOverviewPage";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security overview" };

export default async function AdminSecurityOverviewPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  return <SecurityOverviewContent />;
}
