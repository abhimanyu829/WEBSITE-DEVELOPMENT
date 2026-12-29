import type { Metadata } from "next";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailQueueAdmin } from "@/features/email/service";
import { QueueOpsPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email queue" };

export default async function AdminEmailQueuePage() {
  await requirePlatformAdminForEmailPage("email.queue.manage");
  const initial = await listEmailQueueAdmin();
  return (
    <>
      <div className="admin-head"><div><h1>Live email queue</h1><p>Durable transactional outbox queue with retry/backoff. Cancelling a queued send requires an audited reason.</p></div></div>
      <QueueOpsPanel mode="queue" initial={initial} />
    </>
  );
}
