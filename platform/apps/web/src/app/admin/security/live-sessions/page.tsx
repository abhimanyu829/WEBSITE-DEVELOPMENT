import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listLiveSessions } from "@/features/security/security";
import { AdminLiveSessions, type LiveSessionRow } from "@/components/admin/AdminSecurityPanels";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Live security sessions" };

export default async function AdminLiveSessionsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const sessions = (await listLiveSessions()) as unknown as LiveSessionRow[];
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Live sessions &amp; agent monitoring</h1>
          <p>Every editor session, AI agent run, runtime identity, risk score and security status derived from real records. Use emergency actions only with a recorded reason.</p>
        </div>
      </div>
      <AdminLiveSessions sessions={sessions} />
    </>
  );
}
