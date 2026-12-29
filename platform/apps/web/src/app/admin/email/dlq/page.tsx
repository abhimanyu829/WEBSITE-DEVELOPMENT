import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailDlqAdmin } from "@/features/email/service";
import { QueueOpsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email DLQ" };

export default async function AdminEmailDlqPage() {
  await requirePlatformAdminForEmailPage("email.queue.manage");
  const initial = await listEmailDlqAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Dead-letter queue</h1><p>Emails that exhausted retries or were permanently rejected. Retrying requires an audited reason; expired suppressions can be cleaned by the worker.</p></div></div>
      <QueueOpsPanel mode="dlq" initial={initial} />
    </>
  );
}
