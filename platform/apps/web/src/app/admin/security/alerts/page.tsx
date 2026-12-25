import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listAlertDeliveries, listAlertRecipients } from "@/features/security/alerts";
import { AdminAlertsPanel } from "@/components/admin/AdminSecurityPanels";
import { env } from "@/lib/env";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security alerts" };

export default async function AdminAlertsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.incident.resolve");
  const [deliveries, recipients] = await Promise.all([listAlertDeliveries(), listAlertRecipients()]);
  return (
    <>
      <div className="admin-head">
        <div><h1>Security alerts &amp; red alert outbox</h1><p>Critical incidents enqueue transactional red alerts with duplicate suppression, retry-safe delivery history and no secrets or source content. Browser notifications and email are supplementary; the incident remains in the database if email is unavailable.</p></div>
      </div>
      <AdminAlertsPanel deliveries={deliveries} recipients={recipients} providerConfigured={Boolean(env.securityAlertWebhookUrl && env.securityAlertWebhookToken)} />
    </>
  );
}
