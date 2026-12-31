import { notFound } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { isCurrentRequestTotpExempt, requireAdminTotpSession, requirePlatformAdmin } from "@/lib/auth";
import { AdminShell } from "@/components/admin/AdminShell";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  let auth;
  try {
    auth = await requirePlatformAdmin();
    if (!(await isCurrentRequestTotpExempt())) {
      await requireAdminTotpSession();
    }
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  return (
    <AdminShell adminName={auth.displayName} isDemo={auth.isDemo}>
      {children}
    </AdminShell>
  );
}
