import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowUpRight, CheckCircle2, Cpu, Globe, Layers, Plus, ReceiptIndianRupee, TriangleAlert, Users } from "lucide-react";
import { getStore } from "@getlayers/db";
import { getSandboxProvider } from "@getlayers/sandbox";
import { formatRelativeTime } from "@getlayers/ui";
import { isAppError } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { razorpayConfigured } from "@/lib/services/billing";
import { isClerkConfigured } from "@/lib/auth";
import { isDemoModeAllowed } from "@getlayers/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin overview" };

export default async function AdminOverviewPage() {
  try {
    await requirePlatformAdmin();
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") notFound();
    if (isAppError(error) && (error.code === "FORBIDDEN" || error.code === "UNAUTHENTICATED")) redirect("/dashboard");
    throw error;
  }
  const store = getStore();
  const [stats, orgs, models, templates, flags, sandbox] = await Promise.all([
    store.getPlatformStats(),
    store.listOrgs(),
    store.listModelConfigs(true),
    store.listTemplates(),
    store.listFeatureFlags(),
    getSandboxProvider().health(),
  ]);
  const enabledModels = models.filter((m) => m.is_enabled).length;
  const externalModels = models.filter((m) => m.provider !== "getlayers" && m.is_enabled).length;

  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Platform overview</h1>
          <p>Operate templates, AI models, workspaces, billing and guardrails from one control plane. Every mutation is written to the audit log.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link href="/admin/templates" className="btn btn-primary btn-sm">
            <Plus size={14} /> Upload template
          </Link>
          <Link href="/admin/models" className="btn btn-ghost btn-sm">
            <Cpu size={14} /> Manage models
          </Link>
        </div>
      </div>

      <div className="admin-stats">
        <div className="kpi">
          <span>Workspaces</span>
          <b>{stats.orgs}</b>
          <small>{orgs.filter((o) => o.plan !== "free").length} paid · {orgs.filter((o) => o.suspended_at).length} suspended</small>
        </div>
        <div className="kpi">
          <span>Projects & deployments</span>
          <b>{stats.projects}</b>
          <small>{stats.deployments} snapshot{stats.deployments === 1 ? "" : "s"} published</small>
        </div>
        <div className="kpi">
          <span>Published templates</span>
          <b>{stats.publishedTemplates}</b>
          <small>{stats.templates} total · {templates.filter((t) => t.build_status === "failed").length} failed builds</small>
        </div>
        <div className="kpi">
          <span>AI runs</span>
          <b>{stats.runs}</b>
          <small>
            {stats.failedRuns} failed · {stats.tokensInput.toLocaleString("en-IN")} in / {stats.tokensOutput.toLocaleString("en-IN")} out tokens
          </small>
        </div>
      </div>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <div style={{ display: "grid", gap: 18 }}>
          <section className="glass-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Recent AI runs</h3>
              <Link href="/admin/models" className="btn-link" style={{ fontSize: 12.5, display: "inline-flex", gap: 5, alignItems: "center" }}>
                Model controls <ArrowUpRight size={13} />
              </Link>
            </div>
            {stats.recentRuns.length === 0 ? (
              <p>No AI runs recorded yet. Fork a template in the dashboard and send a prompt to see run records here.</p>
            ) : (
              <div className="table-wrap" style={{ border: 0 }}>
                <table className="data-table" style={{ minWidth: 620 }}>
                  <thead>
                    <tr>
                      <th>Run</th>
                      <th>Status</th>
                      <th>Tokens</th>
                      <th>Cost (₹)</th>
                      <th>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.recentRuns.map((run) => (
                      <tr key={run.id}>
                        <td>
                          <div className="cell-main mono" style={{ fontSize: 11.5 }}>{run.id.slice(0, 8)}</div>
                          <div className="cell-sub">{run.project_id.slice(0, 8)} · {run.model_config_id?.slice(0, 8) ?? "no model"}</div>
                        </td>
                        <td>
                          <span className={`badge ${run.status === "succeeded" ? "success" : run.status === "failed" ? "danger" : "warn"}`}>{run.status}</span>
                        </td>
                        <td>{run.token_input.toLocaleString("en-IN")} / {run.token_output.toLocaleString("en-IN")}</td>
                        <td>{Number(run.cost_estimate ?? 0).toFixed(4)}</td>
                        <td>{formatRelativeTime(run.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="glass-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Workspaces</h3>
              <Link href="/admin/orgs" className="btn-link" style={{ fontSize: 12.5, display: "inline-flex", gap: 5, alignItems: "center" }}>
                Manage organizations <ArrowUpRight size={13} />
              </Link>
            </div>
            {orgs.map((org) => (
              <div key={org.id} className="list-row">
                <div style={{ minWidth: 0 }}>
                  <div className="primary">{org.name}</div>
                  <div className="faint" style={{ fontSize: 11.5 }}>{org.slug}</div>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flex: "0 0 auto" }}>
                  {org.suspended_at && <span className="badge danger">Suspended</span>}
                  <span className={`badge ${org.plan === "free" ? "" : org.plan === "pro" ? "info" : "warn"}`}>{org.plan}</span>
                  <span className="badge">{org.plan_status}</span>
                </div>
              </div>
            ))}
          </section>
        </div>

        <div style={{ display: "grid", gap: 18, alignContent: "start" }}>
          <section className="glass-card">
            <h3>Runtime & configuration</h3>
            <dl className="kv" style={{ marginTop: 14 }}>
              <dt>Database backend</dt>
              <dd>
                <span className={`badge ${store.backend === "supabase" ? "success" : "warn"}`}>{store.backend === "supabase" ? "Supabase Postgres" : "Local JSON demo"}</span>
              </dd>
              <dt>Clerk auth</dt>
              <dd>{isClerkConfigured() ? <span className="badge success">Configured</span> : <span className="badge warn">Demo session fallback</span>}</dd>
              <dt>Razorpay</dt>
              <dd>{razorpayConfigured() ? <span className="badge success">Live keys configured</span> : <span className="badge warn">Demo activation only</span>}</dd>
              <dt>Demo mode allowed</dt>
              <dd>{isDemoModeAllowed() ? <span className="badge warn">Yes — disable in production</span> : <span className="badge success">No — fail closed</span>}</dd>
              <dt>Sandbox provider</dt>
              <dd>
                <span className={`badge ${sandbox.ok ? "success" : "danger"}`}>{sandbox.ok ? "Healthy" : "Unavailable"}</span>
                <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>{sandbox.detail}</div>
              </dd>
              <dt>AI models</dt>
              <dd>{enabledModels} enabled · {externalModels} external enabled · {models.length} configured</dd>
              <dt>MCP calls</dt>
              <dd>{stats.mcpCalls} total · {stats.mcpDenied} denied</dd>
            </dl>
          </section>

          <section className="glass-card">
            <h3>Feature flags</h3>
            <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
              {flags.map((flag) => (
                <div key={flag.key} className="list-row" style={{ padding: "8px 0" }}>
                  <span className="primary mono" style={{ fontSize: 12 }}>{flag.key}</span>
                  <span className={`badge ${flag.enabled ? "success" : ""}`}>{flag.enabled ? "On" : "Off"}</span>
                </div>
              ))}
            </div>
            <Link href="/admin/flags" className="btn btn-ghost btn-sm" style={{ marginTop: 14 }}>
              Edit feature flags <ArrowUpRight size={14} />
            </Link>
          </section>

          <section className="glass-card">
            <h3>Quick actions</h3>
            <div className="quick-grid" style={{ marginTop: 12 }}>
              <Link href="/admin/templates" className="quick-tile">
                <Layers size={16} />
                <strong>Templates</strong>
                <span>Upload, verify, publish</span>
              </Link>
              <Link href="/admin/billing" className="quick-tile">
                <ReceiptIndianRupee size={16} />
                <strong>Billing</strong>
                <span>Webhooks, DLQ, reconcile</span>
              </Link>
              <Link href="/admin/audit" className="quick-tile">
                <CheckCircle2 size={16} />
                <strong>Audit logs</strong>
                <span>Admin & MCP activity</span>
              </Link>
              <Link href="/admin/orgs" className="quick-tile">
                <Users size={16} />
                <strong>Organizations</strong>
                <span>Plans & suspension</span>
              </Link>
            </div>
          </section>

          {(!sandbox.ok || !isClerkConfigured() || !razorpayConfigured()) && (
            <div className="alert info">
              <TriangleAlert size={15} style={{ flex: "0 0 auto", marginTop: 2 }} />
              <span>Some production services are still in local/demo mode. The <Link href="/docs#quickstart" style={{ textDecoration: "underline" }}>docs</Link> list the exact environment variables to switch each one on.</span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
