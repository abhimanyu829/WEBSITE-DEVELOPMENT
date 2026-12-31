import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getActiveEnrollment } from "@getlayers/admin-totp";
import { requirePlatformAdminPage } from "@/lib/auth";
import { AdminTotpRecoveryForm } from "@/components/admin/AdminTotpRecoveryForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - TOTP recovery" };

export default async function AdminTotpRecoveryPage() {
  const auth = await requirePlatformAdminPage();
  const enrollment = await getActiveEnrollment(auth.email);
  if (!enrollment) redirect("/admin/security/totp-setup");
  return <AdminTotpRecoveryForm />;
}
