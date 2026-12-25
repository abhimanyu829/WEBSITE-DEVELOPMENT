import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { getAdminConnectorOps } from "@/features/phase36/connector-service";
import { AdminMcpRegistry } from "@/components/admin/AdminMcpRegistry";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - MCP registry" };

export default async function AdminMcpRegistryPage() {
  await requirePlatformAdminPage();
  const auth = await requireSecurityPagePermission("mcp.policy.manage");
  const ops = await getAdminConnectorOps(auth);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>MCP registry &amp; custom servers</h1>
          <p>Build-time Chat MCP connectors. Entries are available only when a verified adapter and external server configuration exist; otherwise they stay coming soon and not connectable. Live external MCP network calls fail closed when unconfigured.</p>
        </div>
      </div>
      <AdminMcpRegistry
        registry={(ops.mcpRegistry ?? []) as Array<Record<string, unknown>>}
        customServers={(ops.customMcpServers ?? []) as Array<Record<string, unknown>>}
      />
    </>
  );
}
