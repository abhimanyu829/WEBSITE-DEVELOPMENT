import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getSandboxProvider } from "@getlayers/sandbox";
import { getStore } from "@getlayers/db";
import { formatRelativeTime } from "@getlayers/ui";
import { AdminSandboxCleanup } from "@/components/admin/AdminSandboxCleanup";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Sandboxes" };

export default async function AdminSandboxesPage() {
  await requirePlatformAdminPage();
  const store = getStore();
  const [sandboxes, health, orgs] = await Promise.all([store.list("sandboxes", {}), getSandboxProvider().health(), store.listOrgs()]);
  const orgNames = Object.fromEntries(orgs.map((org) => [org.id, org.name]));
  const active = sandboxes.filter((s) => s.status !== "destroyed" && s.status !== "failed");
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Sandboxes</h1>
          <p>Active and expired sandbox handles. The configured provider validates every build artifact; expired records are marked destroyed by the worker cleanup job every cycle.</p>
        </div>
        <AdminSandboxCleanup />
      </div>
      <div className="admin-stats" style={{ gridTemplateColumns: "repeat(3, minmax(0,1fr))" }}>
        <div className="kpi"><span>Provider</span><b style={{ fontSize: 24 }}>{getSandboxProvider().name}</b><small>{health.ok ? "Healthy" : "Unavailable"} · {health.detail}</small></div>
        <div className="kpi"><span>Active handles</span><b>{active.length}</b><small>{sandboxes.length} total records</small></div>
        <div className="kpi"><span>Destroyed</span><b>{sandboxes.filter((s) => s.status === "destroyed").length}</b><small>Cleaned up or TTL expired</small></div>
      </div>
      <div className="table-wrap">
        <table className="data-table" style={{ minWidth: 900 }}>
          <thead>
            <tr>
              <th>Sandbox</th>
              <th>Workspace</th>
              <th>Project</th>
              <th>Status</th>
              <th>Last used</th>
              <th>Expires</th>
            </tr>
          </thead>
          <tbody>
            {sandboxes.map((sandbox) => (
              <tr key={String(sandbox.id)}>
                <td><div className="cell-main mono" style={{ fontSize: 11.5 }}>{String(sandbox.provider_sandbox_id ?? sandbox.id).slice(0, 22)}</div><div className="cell-sub">{String(sandbox.provider ?? "local")}</div></td>
                <td>{orgNames[String(sandbox.org_id)] ?? String(sandbox.org_id ?? "").slice(0, 8)}</td>
                <td className="mono" style={{ fontSize: 11.5 }}>{String(sandbox.project_id ?? "").slice(0, 8)}</td>
                <td><span className={`badge ${sandbox.status === "ready" ? "success" : sandbox.status === "failed" ? "danger" : sandbox.status === "destroyed" ? "" : "warn"}`}>{String(sandbox.status)}</span></td>
                <td>{formatRelativeTime(String(sandbox.last_used_at ?? ""))}</td>
                <td>{formatRelativeTime(String(sandbox.expires_at ?? ""))}</td>
              </tr>
            ))}
            {sandboxes.length === 0 && (
              <tr>
                <td colSpan={6} style={{ padding: 36, textAlign: "center", color: "var(--muted)" }}>No sandbox records yet. Preview and deployment verification on remote providers will appear here.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
