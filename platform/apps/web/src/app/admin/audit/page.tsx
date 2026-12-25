import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { AdminAudit } from "@/components/admin/AdminAudit";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Audit logs" };

export default async function AdminAuditPage() {
  await requirePlatformAdminPage();
  const store = getStore();
  const [audit, mcpAudit, usage] = await Promise.all([store.listAuditLogs({ limit: 120 }), store.listMcpAudit(undefined, 120), store.listUsageEvents(undefined, 120)]);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Audit & usage logs</h1>
          <p>Every privileged action, MCP tool call and billable usage event is traceable. Inputs and outputs are redacted and truncated; secrets and file contents are never written to audit rows.</p>
        </div>
      </div>
      <AdminAudit audit={audit} mcpAudit={mcpAudit} usage={usage as Parameters<typeof AdminAudit>[0]["usage"]} />
    </>
  );
}
