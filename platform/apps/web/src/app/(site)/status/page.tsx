import type { Metadata } from "next";
import Link from "next/link";
import { Activity, ArrowUpRight, CheckCircle2, TriangleAlert } from "lucide-react";
import { getStore } from "@getlayers/db";
import { checkHealth } from "@/lib/health";
import { formatRelativeTime } from "@getlayers/ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Platform status", description: "Live availability of the ABHIBHIDEVELOPER Studio web app, AI gateway, sandboxes, deployments and MCP server." };

const FALLBACK = [
  { key: "web", name: "Web app & API", status: "operational", description: "Editor, dashboard, admin and BFF", updated_at: new Date().toISOString() },
  { key: "ai", name: "AI model gateway", status: "operational", description: "Admin-approved model providers", updated_at: new Date().toISOString() },
  { key: "sandbox", name: "Sandbox & previews", status: "operational", description: "Isolated build verification and previews", updated_at: new Date().toISOString() },
  { key: "deployments", name: "Hosting & deployments", status: "operational", description: "Site publishing, rollbacks and custom domains", updated_at: new Date().toISOString() },
  { key: "mcp", name: "MCP server", status: "operational", description: "External agent access", updated_at: new Date().toISOString() },
];

export default async function StatusPage() {
  const [health] = await Promise.all([checkHealth({ deep: true })]);
  let components = FALLBACK as Array<{ key: string; name: string; status: string; description: string; updated_at: string }>;
  try {
    const stored = await getStore().listStatusComponents();
    if (stored.length > 0) components = stored;
  } catch {
    // keep fallback components when the store is unavailable
  }
  const allOk = health.status === "ok" && components.every((component) => component.status === "operational");
  return (
    <>
      <section className="page-hero" style={{ paddingBottom: 28 }}>
        <div className="shell">
          <span className="eyebrow-pill">
            <Activity size={14} /> Public status page
          </span>
          <h1>{allOk ? "All systems operational." : "Some systems need attention."}</h1>
          <p>Live health of the web application, AI gateway, sandbox runtime, hosting and MCP server. Updated on every request; values are read from the same checks used by deployment readiness probes.</p>
          <div className="chip-row" style={{ marginTop: 20 }}>
            <span className={`badge ${allOk ? "success" : "warn"}`} style={{ height: 32, padding: "0 13px" }}>
              {allOk ? <CheckCircle2 size={13} /> : <TriangleAlert size={13} />}
              {allOk ? "Operational" : "Degraded"}
            </span>
            <span className="chip">Version {health.version}</span>
            <span className="chip">Checked {formatRelativeTime(health.timestamp)}</span>
          </div>
        </div>
      </section>
      <section style={{ paddingBottom: 56 }}>
        <div className="shell">
          <div className="glass-card" style={{ marginBottom: 18 }}>
            <h3>Platform checks</h3>
            <div className="three-col" style={{ marginTop: 16 }}>
              <div className="quick-tile">
                <span>Database</span>
                <strong style={{ textTransform: "capitalize" }}>{health.checks.database.replace("_", " ")}</strong>
              </div>
              <div className="quick-tile">
                <span>Rate-limit store / Redis</span>
                <strong style={{ textTransform: "capitalize" }}>{health.checks.redis.replace("_", " ")}</strong>
              </div>
              <div className="quick-tile">
                <span>Overall readiness</span>
                <strong style={{ textTransform: "capitalize" }}>{health.status}</strong>
              </div>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table" style={{ minWidth: 720 }}>
              <thead>
                <tr>
                  <th>Component</th>
                  <th>Description</th>
                  <th>Status</th>
                  <th>Last updated</th>
                </tr>
              </thead>
              <tbody>
                {components.map((component) => (
                  <tr key={component.key}>
                    <td className="cell-main">{component.name}</td>
                    <td>{component.description}</td>
                    <td>
                      <span className={`badge ${component.status === "operational" ? "success" : component.status === "outage" ? "danger" : "warn"}`} style={{ textTransform: "capitalize" }}>
                        {component.status}
                      </span>
                    </td>
                    <td>{formatRelativeTime(component.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="alert info" style={{ marginTop: 18 }}>
            <Activity size={15} style={{ flex: "0 0 auto", marginTop: 2 }} />
            <span>
              Incident updates are posted here and in the support channel. For urgent issues open a ticket from{" "}
              <Link href="/dashboard/support" style={{ textDecoration: "underline" }}>
                Dashboard → Support
              </Link>{" "}
              or email support@abhihideveloper.tech. <Link href="/contact" style={{ textDecoration: "underline" }}>Contact options <ArrowUpRight size={12} style={{ display: "inline" }} /></Link>
            </span>
          </div>
        </div>
      </section>
    </>
  );
}
