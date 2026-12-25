import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listTerminalInspector } from "@/features/security/security";
import { terminalRuntimeHealth } from "@/features/terminal/terminal";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Terminal security inspector" };

export default async function AdminTerminalInspectorPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const [requests, runtime] = await Promise.all([listTerminalInspector(), terminalRuntimeHealth()]);
  return (
    <>
      <div className="admin-head">
        <div><h1>Terminal security inspector</h1><p>Structured terminal requests, policy decisions and redacted execution metadata. No live shell is exposed to administrators and secrets are redacted before storage/display.</p></div>
      </div>
      <div className={`alert ${runtime.configured ? (runtime.ok ? "success" : "error") : "info"}`}>
        Runtime: {runtime.configured ? (runtime.ok ? "configured and healthy" : `configured but unhealthy: ${runtime.detail}`) : "not configured (AGENT_TERMINAL_RUNNER_URL / AGENT_TERMINAL_RUNNER_TOKEN missing; requests fail closed)"}
      </div>
      <section className="glass-card" style={{ marginTop: 16 }}>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 1100 }}>
            <thead><tr><th>Created</th><th>Session</th><th>Operation</th><th>Executable</th><th>CWD</th><th>Policy profile</th><th>Status</th><th>Exit</th><th>Duration</th><th>Classification</th><th /></tr></thead>
            <tbody>
              {requests.map((request) => (
                <tr key={String(request.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{String(request.created_at ?? "").slice(0, 19).replace("T", " ")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{String(request.editor_session_id).slice(0, 10)}...</td>
                  <td>{String(request.operation_category)}</td>
                  <td className="mono">{String(request.executable)}</td>
                  <td className="mono">{String(request.cwd)}</td>
                  <td>{String(request.policy_profile)}</td>
                  <td><span className={`badge ${request.status === "succeeded" ? "success" : request.status === "denied" ? "danger" : request.status === "denied" ? "danger" : "warn"}`}>{String(request.status)}</span></td>
                  <td>{String(request.exit_code ?? "-")}</td>
                  <td>{String(request.duration_ms ?? "-")} ms</td>
                  <td>{String(request.output_classification ?? "-")}</td>
                  <td><Link href={`/admin/security/terminal/${String(request.id)}`} className="btn btn-ghost btn-sm">Inspect</Link></td>
                </tr>
              ))}
              {requests.length === 0 && <tr><td colSpan={11} className="muted">No terminal requests recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
