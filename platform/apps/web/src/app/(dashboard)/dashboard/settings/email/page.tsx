import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { ensureEmailSeed, getUserEmailPreferences } from "@getlayers/email-core";
import { EmailPreferencesForm } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Email preferences" };

export default async function DashboardEmailSettingsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  await ensureEmailSeed();
  const preferences = await getUserEmailPreferences(auth.userId);
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Preferences</span>
          <h1>Email preferences.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>Control the optional updates you receive. Critical transactional and security emails (OTP, invoices, payment receipts, security alerts) are always sent.</p>
        </div>
        <Link href="/dashboard/notifications" className="btn btn-ghost btn-sm">In-app notifications</Link>
      </div>
      <EmailPreferencesForm initial={preferences as unknown as Record<string, unknown>} />
    </>
  );
}
