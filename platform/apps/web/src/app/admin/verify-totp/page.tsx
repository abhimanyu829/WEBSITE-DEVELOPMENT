import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getActiveEnrollment } from "@getlayers/admin-totp";
import { getAdminTotpSession, requirePlatformAdminPage } from "@/lib/auth";
import { AdminTotpVerifyForm } from "@/components/admin/AdminTotpVerifyForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Verify TOTP" };

export default async function AdminVerifyTotpPage() {
  const auth = await requirePlatformAdminPage();
  const enrollment = await getActiveEnrollment(auth.email);
  if (!enrollment) redirect("/admin/security/totp-setup");
  const session = await getAdminTotpSession();
  if (session && session.email.toLowerCase() === auth.email.toLowerCase()) redirect("/admin");
  return <AdminTotpVerifyForm />;
}
