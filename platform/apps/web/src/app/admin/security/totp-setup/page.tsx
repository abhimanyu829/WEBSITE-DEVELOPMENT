import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getActiveEnrollment } from "@getlayers/admin-totp";
import { requirePlatformAdminPage } from "@/lib/auth";
import { AdminTotpSetupWizard } from "@/components/admin/AdminTotpSetupWizard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - TOTP setup" };

export default async function AdminTotpSetupPage() {
  const auth = await requirePlatformAdminPage();
  const enrollment = await getActiveEnrollment(auth.email);
  if (enrollment) redirect("/admin/verify-totp");
  return <AdminTotpSetupWizard />;
}
