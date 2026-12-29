import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailLogsAdmin } from "@/features/email/service";
import { QueueOpsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email logs" };

export default async function AdminEmailLogsPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const logs = await listEmailLogsAdmin({ limit: 250 });
  return (
    <>
      <div className="admin-head"><div><h1>Email send logs</h1><p>Filterable delivery history. Recipient addresses are masked in the UI and application logs never contain PII or env values.</p></div></div>
      <QueueOpsPanel mode="logs" initial={{ logs }} />
    </>
  );
}
