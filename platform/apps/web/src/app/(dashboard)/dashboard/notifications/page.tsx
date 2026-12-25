import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { listNotifications } from "@/features/activity/activity";
import { NotificationsPanel } from "@/components/dashboard/NotificationsPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Notifications" };

export default async function NotificationsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [notifications, preferences] = await Promise.all([
    listNotifications(auth.orgId, auth.userId, { limit: 100 }),
    getStore().list<Record<string, unknown>>("notification_preferences", { org_id: auth.orgId, user_id: auth.userId }, { limit: 100 }),
  ]);

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Inbox</span>
          <h1>Notifications.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 620 }}>
            In-app notifications for billing, credits, integrations, deployments and domains. Email delivery is attempted only when an email provider is configured.
          </p>
        </div>
      </div>
      <NotificationsPanel initial={notifications} preferenceRows={preferences} />
    </>
  );
}
