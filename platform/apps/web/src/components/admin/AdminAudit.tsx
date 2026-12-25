"use client";

import { useMemo, useState } from "react";
import { Activity, Clock, Download, ListTree, Search, Workflow } from "lucide-react";
import type { AuditLogRow, McpToolAuditRow } from "@getlayers/shared";
import { formatRelativeTime } from "@getlayers/ui";

type UsageRow = { id: string; org_id: string; user_id: string | null; event_type: string; metadata: Record<string, unknown> | null; created_at: string };

function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  const neutralized = /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${neutralized.replace(/"/g, '""').slice(0, 2000)}"`;
}

export function AdminAudit({ audit, mcpAudit, usage }: { audit: AuditLogRow[]; mcpAudit: McpToolAuditRow[]; usage: UsageRow[] }) {
  const [tab, setTab] = useState<"audit" | "mcp" | "usage">("audit");
  const [query, setQuery] = useState("");
  const [action, setAction] = useState("all");

  const actions = useMemo(() => Array.from(new Set(audit.map((row) => row.action))).sort(), [audit]);
  const q = query.trim().toLowerCase();
  const filteredAudit = useMemo(
    () =>
      audit.filter((row) => {
        if (action !== "all" && row.action !== action) return false;
        if (!q) return true;
        return `${row.action} ${row.resource_type} ${row.org_id ?? ""} ${row.actor_user_id ?? ""} ${JSON.stringify(row.metadata ?? {})}`.toLowerCase().includes(q);
      }),
    [audit, action, q],
  );
  const filteredMcp = useMemo(() => (q ? mcpAudit.filter((row) => `${row.tool_name} ${row.status} ${row.org_id} ${row.input_summary} ${row.output_summary}`.toLowerCase().includes(q)) : mcpAudit), [mcpAudit, q]);
  const filteredUsage = useMemo(() => (q ? usage.filter((row) => `${row.event_type} ${row.org_id} ${row.user_id ?? ""} ${JSON.stringify(row.metadata ?? {})}`.toLowerCase().includes(q)) : usage), [usage, q]);

  function exportCsv() {
    let header: string[] = [];
    let rows: unknown[][] = [];
    let name = "audit-logs";
    if (tab === "audit") {
      name = "admin-audit";
      header = ["created_at", "action", "resource_type", "resource_id", "actor_user_id", "org_id", "metadata"];
      rows = filteredAudit.map((row) => [row.created_at, row.action, row.resource_type, row.resource_id ?? "", row.actor_user_id ?? "", row.org_id ?? "", row.metadata ?? {}]);
    } else if (tab === "mcp") {
      name = "mcp-audit";
      header = ["created_at", "tool_name", "status", "latency_ms", "org_id", "user_id", "input_summary", "output_summary"];
      rows = filteredMcp.map((row) => [row.created_at, row.tool_name, row.status, row.latency_ms, row.org_id, row.user_id ?? "", row.input_summary, row.output_summary]);
    } else {
      name = "usage-events";
      header = ["created_at", "event_type", "org_id", "user_id", "metadata"];
      rows = filteredUsage.map((row) => [row.created_at, row.event_type, row.org_id, row.user_id ?? "", row.metadata ?? {}]);
    }
    const csv = [header.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <div className="filter-bar" style={{ marginBottom: 14 }}>
        <div className="filter-search">
          <Search size={16} aria-hidden="true" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter by action, org, user, tool or metadata…" aria-label="Filter logs" />
        </div>
        {tab === "audit" && (
          <select className="select" style={{ width: "auto", height: 44, borderRadius: 999, paddingLeft: 16 }} value={action} onChange={(event) => setAction(event.target.value)} aria-label="Filter by action">
            <option value="all">All actions</option>
            {actions.map((item) => (
              <option key={item} value={item}>{item}</option>
            ))}
          </select>
        )}
        <button type="button" className="btn btn-ghost btn-sm" style={{ height: 44 }} onClick={exportCsv}>
          <Download size={14} /> Export CSV
        </button>
      </div>
      <div className="tabs" style={{ marginBottom: 16 }}>
        <button type="button" className={tab === "audit" ? "active" : ""} onClick={() => setTab("audit")}>
          <Activity size={12} style={{ display: "inline", marginRight: 5 }} /> Admin audit · {filteredAudit.length}
        </button>
        <button type="button" className={tab === "mcp" ? "active" : ""} onClick={() => setTab("mcp")}>
          <Workflow size={12} style={{ display: "inline", marginRight: 5 }} /> MCP calls · {filteredMcp.length}
        </button>
        <button type="button" className={tab === "usage" ? "active" : ""} onClick={() => setTab("usage")}>
          <ListTree size={12} style={{ display: "inline", marginRight: 5 }} /> Usage events · {filteredUsage.length}
        </button>
      </div>

      {tab === "audit" && (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 920 }}>
            <thead>
              <tr><th>When</th><th>Action</th><th>Resource</th><th>Actor</th><th>Workspace</th><th>Metadata</th></tr>
            </thead>
            <tbody>
              {filteredAudit.map((row) => (
                <tr key={row.id}>
                  <td style={{ whiteSpace: "nowrap" }}><Clock size={11} style={{ display: "inline", marginRight: 4, color: "var(--faint)" }} />{formatRelativeTime(row.created_at)}</td>
                  <td className="cell-main">{row.action}</td>
                  <td>{row.resource_type}{row.resource_id && <div className="cell-sub mono">{row.resource_id.slice(0, 12)}</div>}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{row.actor_user_id ? row.actor_user_id.slice(0, 8) : "system"}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{row.org_id ? row.org_id.slice(0, 8) : "platform"}</td>
                  <td className="mono" style={{ fontSize: 11, maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={JSON.stringify(row.metadata ?? {})}>{row.metadata ? JSON.stringify(row.metadata) : "—"}</td>
                </tr>
              ))}
              {filteredAudit.length === 0 && <tr><td colSpan={6} style={{ padding: 34, textAlign: "center", color: "var(--muted)" }}>No matching audit entries.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === "mcp" && (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 920 }}>
            <thead><tr><th>When</th><th>Tool</th><th>Status</th><th>Latency</th><th>Workspace</th><th>Input (redacted)</th></tr></thead>
            <tbody>
              {filteredMcp.map((row) => (
                <tr key={row.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{formatRelativeTime(row.created_at)}</td>
                  <td className="mono" style={{ color: "#dfe6ff", fontSize: 12 }}>{row.tool_name}</td>
                  <td><span className={`badge ${row.status === "ok" ? "success" : row.status === "denied" ? "danger" : "warn"}`}>{row.status}</span></td>
                  <td>{row.latency_ms} ms</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{row.org_id.slice(0, 8)}</td>
                  <td className="mono" style={{ fontSize: 11, maxWidth: 340, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.input_summary}>{row.input_summary}</td>
                </tr>
              ))}
              {filteredMcp.length === 0 && <tr><td colSpan={6} style={{ padding: 34, textAlign: "center", color: "var(--muted)" }}>No matching MCP tool calls.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === "usage" && (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 840 }}>
            <thead><tr><th>When</th><th>Event</th><th>Workspace</th><th>User</th><th>Metadata</th></tr></thead>
            <tbody>
              {filteredUsage.map((row) => (
                <tr key={row.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{formatRelativeTime(row.created_at)}</td>
                  <td className="cell-main">{row.event_type}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{row.org_id.slice(0, 8)}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{row.user_id ? row.user_id.slice(0, 8) : "system"}</td>
                  <td className="mono" style={{ fontSize: 11, maxWidth: 380, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={JSON.stringify(row.metadata ?? {})}>{row.metadata ? JSON.stringify(row.metadata) : "—"}</td>
                </tr>
              ))}
              {filteredUsage.length === 0 && <tr><td colSpan={5} style={{ padding: 34, textAlign: "center", color: "var(--muted)" }}>No matching usage events.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
