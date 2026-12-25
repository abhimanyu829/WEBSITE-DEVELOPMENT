import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { getMcpPublicUrl } from "@/lib/mcp-url";
import { McpPanel } from "@/components/McpPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MCP connections" };

export default async function McpDashboardPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const store = getStore();
  const [keys, connections, audit, entitlements] = await Promise.all([
    store.listMcpApiKeys(auth.orgId),
    store.listMcpConnections(auth.orgId),
    store.listMcpAudit(auth.orgId, 20),
    store.getEntitlements(auth.orgId),
  ]);
  const mcpAccess = entitlements.find((e) => e.feature === "mcp_access");
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">MCP server</span>
          <h1>Let your agents build for you.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>
            Create workspace keys for Claude Desktop, Cursor, Codex or custom agents. Every call is scoped to this workspace, rate-limited, entitlement-checked and written to the audit log below.
          </p>
        </div>
        <Link href="/mcp" className="btn btn-ghost">
          Setup guide <ArrowUpRight size={15} />
        </Link>
      </div>
      <McpPanel
        initialKeys={keys.map((key) => ({ id: key.id, label: key.label, key_prefix: key.key_prefix, last_used_at: key.last_used_at, revoked_at: key.revoked_at, created_at: key.created_at }))}
        initialConnections={connections.map((connection) => ({ id: connection.id, server_url: connection.server_url, server_label: connection.server_label, auth_type: connection.auth_type, is_active: connection.is_active, created_at: connection.created_at }))}
        initialAudit={audit.map((row) => ({ id: row.id, tool_name: row.tool_name, input_summary: row.input_summary, output_summary: row.output_summary, latency_ms: row.latency_ms, status: row.status, created_at: row.created_at }))}
        mcpUrl={getMcpPublicUrl()}
        hasAccess={(mcpAccess?.limit_value ?? 0) >= 1}
      />
    </>
  );
}
