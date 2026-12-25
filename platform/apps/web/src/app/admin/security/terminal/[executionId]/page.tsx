import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listTerminalInspector } from "@/features/security/security";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Terminal execution detail" };

export default async function AdminTerminalDetailPage({ params }: { params: Promise<{ executionId: string }> }) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.session.inspect");
  const { executionId } = await params;
  const requests = await listTerminalInspector();
  const request = requests.find((row) => String(row.id) === executionId || String(row.request_id) === executionId);
  if (!request) {
    return <div className="alert error">Terminal request not found.</div>;
  }
  const decisions = Array.isArray(request.policyDecisions) ? (request.policyDecisions as Array<Record<string, unknown>>) : [];
  const events = Array.isArray(request.events) ? (request.events as Array<Record<string, unknown>>) : [];
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="admin-head">
        <div><h1>Terminal execution {String(request.request_id)}</h1><p><Link href="/admin/security/terminal" style={{ textDecoration: "underline" }}>Back to terminal inspector</Link></p></div>
      </div>
      <section className="glass-card">
        <h3>Request metadata</h3>
        <dl className="kv">
          <dt>Session</dt><dd className="mono">{String(request.editor_session_id)}</dd>
          <dt>Project</dt><dd className="mono">{String(request.project_id)}</dd>
          <dt>Operation</dt><dd>{String(request.operation_category)}</dd>
          <dt>Executable</dt><dd className="mono">{String(request.executable)}</dd>
          <dt>Arguments (structured)</dt><dd className="mono" style={{ overflowWrap: "anywhere" }}>{JSON.stringify(request.args ?? [])}</dd>
          <dt>CWD</dt><dd className="mono">{String(request.cwd)}</dd>
          <dt>Policy profile</dt><dd>{String(request.policy_profile)}</dd>
          <dt>Status</dt><dd>{String(request.status)}</dd>
          <dt>Exit code</dt><dd>{String(request.exit_code ?? "-")}</dd>
          <dt>Duration</dt><dd>{String(request.duration_ms ?? "-")} ms</dd>
          <dt>Summary</dt><dd>{String(request.result_summary ?? "-")}</dd>
          <dt>Output classification</dt><dd>{String(request.output_classification ?? "-")}</dd>
        </dl>
      </section>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Policy decisions</h3>
          {decisions.length === 0 ? <p className="muted">No policy decisions recorded.</p> : decisions.map((decision) => (
            <div key={String(decision.id)} className="list-row">
              <div><div className="primary">{String(decision.decision)} - {String(decision.code)}</div><div className="secondary">{String(decision.reason ?? "")}</div><div className="faint" style={{ fontSize: 11 }}>profile {String(decision.profile_key ?? "-")} · rule {String(decision.matched_rule ?? "-")}</div></div>
              <span className={`badge ${decision.decision === "allow" ? "success" : "danger"}`}>{String(decision.decision)}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Redacted execution events</h3>
          {events.map((event) => (
            <div key={String(event.id)} className="quick-tile" style={{ cursor: "default", marginBottom: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><strong style={{ fontSize: 12 }}>{String(event.event_type)}</strong><span className="faint" style={{ fontSize: 11 }}>{String(event.occurred_at ?? "")}</span></div>
              {event.redacted_output ? <pre className="code-block" style={{ whiteSpace: "pre-wrap", padding: 10, marginTop: 6, maxHeight: 260, overflow: "auto", fontSize: 11 }}>{String(event.redacted_output)}</pre> : <div className="secondary">{JSON.stringify(event.detail ?? {})}</div>}
            </div>
          ))}
          {events.length === 0 && <p className="muted">No execution events recorded.</p>}
        </section>
      </div>
    </div>
  );
}
