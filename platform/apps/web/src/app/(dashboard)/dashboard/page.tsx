import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, ArrowUpRight, Check, Clock, FileText, Globe, KeyRound, Layers, ShieldCheck, Sparkles, Workflow } from "lucide-react";
import { getStore } from "@getlayers/db";
import { formatRelativeTime } from "@getlayers/ui";
import { FEATURE_LABELS, getPlan, isAppError, type AuditLogRow, type FeatureKey, type ProjectRow, type TemplateRow } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { deduplicateTemplateProjects } from "@/lib/projects/dedupe";
import { PlatformAdminOnly } from "@/components/platform-admin-only";
import { OpenProjectStudioButton } from "@/components/studio/OpenProjectStudioButton";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dashboard" };

function statusBadge(status: string) {
  switch (status) {
    case "deployed":
      return "badge success";
    case "preview_ready":
      return "badge info";
    case "failed":
      return "badge danger";
    case "archived":
      return "badge";
    default:
      return "badge warn";
  }
}

function meterFor(feature: FeatureKey, used: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

export default async function DashboardPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const store = getStore();
  const [org, entitlements, projects, templates, auditLogs, deployments, mcpKeys] = await Promise.all([
    store.requireOrg(auth.orgId),
    store.getEntitlements(auth.orgId),
    store.listProjects(auth.orgId, true),
    store.listTemplates(),
    store.listAuditLogs({ orgId: auth.orgId, limit: 8 }),
    store.listDeploymentsForOrg(auth.orgId),
    store.listMcpApiKeys(auth.orgId),
  ]);
  const templateMap = new Map<string, TemplateRow>(templates.map((t) => [t.id, t]));
  const visibleProjects = deduplicateTemplateProjects(projects);
  const activeProjects = visibleProjects.filter((p) => p.status !== "archived" && !p.archived_at);
  const plan = getPlan(org.plan);
  const featuredTemplate = templates.find((t) => t.is_published && t.tier === "free") ?? templates[0];
  const usedEdits = entitlements.find((e) => e.feature === "ai_edits");
  const usedProjects = entitlements.find((e) => e.feature === "project_limit");
  const usedDeploys = entitlements.find((e) => e.feature === "deployments");
  const visibleEntitlements = entitlements.filter((e) => ["project_limit", "ai_edits", "deployments", "mcp_access", "premium_models", "custom_domains"].includes(e.feature));

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Workspace · {org.name}</span>
          <h1>Welcome back, {auth.displayName.split(" ")[0]}.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 600 }}>
            Fork a template, prompt-edit it with admin-approved models and publish to the internet. Your plan is{" "}
            <strong style={{ color: "#fff" }}>{plan.name}</strong>
            {org.plan_current_period_end ? ` · renews ${new Date(org.plan_current_period_end).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : org.plan === "enterprise" ? " · lifetime access" : ""}.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <Link href="/templates" className="btn btn-primary">
            <Sparkles size={16} /> New project
          </Link>
          {auth.isPlatformAdmin && (
            <PlatformAdminOnly>
              <Link href="/admin/verify-totp" className="btn btn-ghost">
                <ShieldCheck size={16} /> Admin panel
              </Link>
            </PlatformAdminOnly>
          )}
        </div>
      </div>

      {auth.isDemo && (
        <div className="alert info" style={{ marginBottom: 22 }}>
          <ShieldCheck size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
          <span>
            <strong>Local demo workspace.</strong> You are signed in as the seeded owner and platform admin. Billing uses demo activation until Razorpay keys are added, and the built-in Studio Local Engine needs no AI keys. Set Clerk, Supabase and Razorpay keys for production.
          </span>
        </div>
      )}

      <div className="usage-grid" style={{ marginBottom: 26 }}>
        <div className="usage-card">
          <div className="usage-card-head">
            <span>Active projects</span>
            <b>
              {activeProjects.length} <small>/ {usedProjects?.limit_value ?? plan.limits.project_limit}</small>
            </b>
          </div>
          <div className={`meter ${meterFor("project_limit", activeProjects.length, usedProjects?.limit_value ?? 1) > 85 ? "warn" : ""}`}>
            <i style={{ width: `${meterFor("project_limit", activeProjects.length, usedProjects?.limit_value ?? 1)}%` }} />
          </div>
          <div className="usage-foot">{plan.name} plan · archive a project to free a slot</div>
        </div>
        <div className="usage-card">
          <div className="usage-card-head">
            <span>AI edits this month</span>
            <b>
              {usedEdits?.used_value ?? 0} <small>/ {usedEdits?.limit_value ?? plan.limits.ai_edits}</small>
            </b>
          </div>
          <div className={`meter ${meterFor("ai_edits", usedEdits?.used_value ?? 0, usedEdits?.limit_value ?? 1) > 85 ? "warn" : ""}`}>
            <i style={{ width: `${meterFor("ai_edits", usedEdits?.used_value ?? 0, usedEdits?.limit_value ?? 1)}%` }} />
          </div>
          <div className="usage-foot">Only successful edits that change files are counted</div>
        </div>
        <div className="usage-card">
          <div className="usage-card-head">
            <span>Deployments this month</span>
            <b>
              {usedDeploys?.used_value ?? 0} <small>/ {usedDeploys?.limit_value ?? plan.limits.deployments}</small>
            </b>
          </div>
          <div className={`meter ${meterFor("deployments", usedDeploys?.used_value ?? 0, usedDeploys?.limit_value ?? 1) > 85 ? "warn" : ""}`}>
            <i style={{ width: `${meterFor("deployments", usedDeploys?.used_value ?? 0, usedDeploys?.limit_value ?? 1)}%` }} />
          </div>
          <div className="usage-foot">{deployments.length} total deployment{deployments.length === 1 ? "" : "s"} recorded</div>
        </div>
      </div>

      <div className="section-head" style={{ marginBottom: 16 }}>
        <div>
          <h2 style={{ fontSize: 30 }}>Your projects</h2>
          <p style={{ marginTop: 6 }}>Every project is a private remix with its own chat, versions and deployments.</p>
        </div>
        <Link href="/templates" className="btn btn-ghost btn-sm">
          Fork a template <ArrowRight size={14} />
        </Link>
      </div>

      {visibleProjects.length === 0 ? (
        <div className="empty-state" style={{ marginBottom: 10 }}>
          <h3>No projects yet.</h3>
          <p>Pick a template from the library and the Studio will create your first project automatically.</p>
          <Link href="/templates" className="btn btn-primary">
            Browse templates <ArrowRight size={15} />
          </Link>
        </div>
      ) : (
        <div className="project-grid">
          {visibleProjects.map((project: ProjectRow) => {
            const template = project.template_id ? templateMap.get(project.template_id) : undefined;
            const cover = template?.thumbnail_url || "/templates/kova.webp";
            const archived = project.status === "archived" || Boolean(project.archived_at);
            return (
              <article key={project.id} className="project-card" style={archived ? { opacity: 0.68 } : undefined}>
                <div className="project-cover">
                  <img src={cover} alt="" />
                  <span className={statusBadge(project.status)}>{archived ? "Archived" : project.status.replace("_", " ")}</span>
                </div>
                <div className="project-body">
                  <h3>{project.name}</h3>
                  <p>
                    {template?.title ? `From ${template.title}` : "Blank project"} · edited {formatRelativeTime(project.last_activity_at)}
                  </p>
                  <div className="project-actions">
                    {!archived && (
                      <OpenProjectStudioButton projectId={project.id} />
                    )}
                    {project.deployed_url && (
                      <a href={project.deployed_url} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                        <Globe size={14} /> Live site
                      </a>
                    )}
                    {archived && <span className="badge">Restore from Studio settings</span>}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="dash-panels">
        <section className="glass-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>Recent activity</h3>
            <span className="badge">Audit log</span>
          </div>
          {auditLogs.length === 0 ? (
            <p>No activity yet. Fork a template to get started.</p>
          ) : (
            <div>
              {auditLogs.map((log: AuditLogRow) => (
                <div key={log.id} className="list-row">
                  <span className="primary" style={{ flex: "0 0 auto" }}>
                    {log.action.replace(/[._]/g, " ")}
                  </span>
                  <span className="secondary">{log.resource_type}{log.resource_id ? ` · ${log.resource_id.slice(0, 8)}` : ""}</span>
                  <span className="faint" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                    <Clock size={11} style={{ display: "inline", marginRight: 4 }} />
                    {formatRelativeTime(log.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <div style={{ display: "grid", gap: 16 }}>
          {featuredTemplate && (
            <section className="glass-card" style={{ background: "radial-gradient(420px 220px at 85% 0%, rgba(191,208,255,.18), transparent 70%), linear-gradient(160deg,#151515,#0a0a0a)" }}>
              <span className="eyebrow-pill" style={{ marginBottom: 12 }}>
                <Layers size={13} /> Suggested next step
              </span>
              <h3>Remix {featuredTemplate.title}</h3>
              <p>{featuredTemplate.description}</p>
              <Link href={`/templates/${featuredTemplate.slug}`} className="btn btn-primary btn-sm" style={{ marginTop: 16 }}>
                Preview template <ArrowUpRight size={14} />
              </Link>
            </section>
          )}

          <section className="glass-card">
            <h3>Quick links</h3>
            <div className="quick-grid" style={{ marginTop: 14 }}>
              <Link href="/dashboard/billing" className="quick-tile">
                <strong>Billing & usage</strong>
                <span>Plan, meters and upgrade</span>
              </Link>
              <Link href="/dashboard/mcp" className="quick-tile">
                <strong>MCP keys · {mcpKeys.filter((k) => !k.revoked_at).length} active</strong>
                <span>Connect Claude, Cursor or Codex</span>
              </Link>
              <Link href="/dashboard/domains" className="quick-tile">
                <strong>Custom domains</strong>
                <span>Add a CNAME and verify DNS</span>
              </Link>
              <Link href="/docs" className="quick-tile">
                <strong>Documentation</strong>
                <span>Editor, API and security</span>
              </Link>
            </div>
          </section>
        </div>
      </div>

      <section className="glass-card" style={{ marginTop: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>Plan entitlements</h3>
          <Link href="/dashboard/billing" className="btn-link" style={{ fontSize: 13, display: "inline-flex", gap: 5, alignItems: "center" }}>
            Manage plan <ArrowUpRight size={13} />
          </Link>
        </div>
        <div className="three-col" style={{ gap: 10 }}>
          {visibleEntitlements.map((item) => {
            const label = FEATURE_LABELS[item.feature as FeatureKey] ?? item.feature;
            const boolean = item.feature === "mcp_access" || item.feature === "premium_models";
            return (
              <div key={item.feature} className="quick-tile" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 13, color: "#d0d0d0" }}>
                  {boolean ? (item.limit_value > 0 ? <Check size={14} style={{ color: "var(--success)" }} /> : <span className="faint">—</span>) : <FileText size={13} style={{ color: "var(--faint)" }} />}
                  {label}
                </span>
                <strong style={{ fontSize: 13, fontWeight: 500 }}>
                  {boolean
                    ? item.limit_value > 0
                      ? "Included"
                      : "Locked"
                    : `${item.feature === "project_limit" ? activeProjects.length : item.used_value} / ${item.limit_value}`}
                </strong>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
