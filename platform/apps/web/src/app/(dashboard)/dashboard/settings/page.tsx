import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowUpRight, Building2, ShieldCheck, Users } from "lucide-react";
import { getStore } from "@getlayers/db";
import { formatDate } from "@getlayers/ui";
import { FEATURE_LABELS, getPlan, isAppError, type FeatureKey } from "@getlayers/shared";
import { getAuthContext, isClerkConfigured } from "@/lib/auth";
import { getDashboardWidgetPreferences, listProjectFolders, listWorkspaceMembers } from "@/features/dashboard/dashboard";
import { WorkspaceTools } from "@/components/dashboard/WorkspaceTools";
import { PlatformAdminOnly } from "@/components/platform-admin-only";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Workspace settings" };

export default async function SettingsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const store = getStore();
  const [org, members, projects, folders, widgets, workspaceMembers] = await Promise.all([
    store.requireOrg(auth.orgId),
    store.getMemberProfiles(auth.orgId),
    store.listProjects(auth.orgId, true),
    listProjectFolders(auth.orgId),
    getDashboardWidgetPreferences(auth.orgId, auth.userId),
    listWorkspaceMembers(auth.orgId),
  ]);
  const plan = getPlan(org.plan);
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Workspace</span>
          <h1>Settings & team.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 620 }}>
            Workspace identity, members, plan limits and admin controls. Organisation membership is managed by Clerk when Clerk keys are configured.
          </p>
        </div>
        {auth.isPlatformAdmin && (
          <PlatformAdminOnly>
            <Link href="/admin" className="btn btn-ghost">
              <ShieldCheck size={15} /> Platform admin
            </Link>
          </PlatformAdminOnly>
        )}
      </div>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
            <Building2 size={17} />
            <h3 style={{ margin: 0 }}>Workspace profile</h3>
          </div>
          <dl className="kv">
            <dt>Name</dt>
            <dd>{org.name}</dd>
            <dt>Slug</dt>
            <dd className="mono">{org.slug}</dd>
            <dt>Workspace ID</dt>
            <dd className="mono" style={{ fontSize: 12 }}>{org.id}</dd>
            <dt>Clerk organisation</dt>
            <dd className="mono" style={{ fontSize: 12 }}>{org.clerk_org_id ?? "Local demo workspace (not linked to Clerk)"}</dd>
            <dt>Plan</dt>
            <dd>
              {plan.name} · {org.plan_status} · {org.plan_source}
            </dd>
            <dt>Renews / expires</dt>
            <dd>{org.plan === "enterprise" ? "Lifetime" : formatDate(org.plan_current_period_end)}</dd>
            <dt>Created</dt>
            <dd>{formatDate(org.created_at)}</dd>
            <dt>Projects</dt>
            <dd>{projects.filter((p) => p.status !== "archived").length} active · {projects.length} total</dd>
          </dl>
          <div className="alert info" style={{ marginTop: 20 }}>
            {isClerkConfigured()
              ? "Organisation name, logo, members and invitations are managed from the Clerk organisation switcher in the top bar."
              : "Clerk keys are not configured, so workspace settings are read-only in demo mode. Add Clerk keys to invite teammates and switch organisations."}
          </div>
        </section>

        <div style={{ display: "grid", gap: 16 }}>
          <section className="glass-card">
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
              <Users size={17} />
              <h3 style={{ margin: 0 }}>Members</h3>
            </div>
            {members.map(({ membership, profile }) => (
              <div key={membership.user_id} className="list-row">
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <span className="float-avatar">{(profile?.display_name || profile?.email || "U").slice(0, 2).toUpperCase()}</span>
                  <div style={{ minWidth: 0 }}>
                    <div className="primary">{profile?.display_name || "Unnamed member"}</div>
                    <div className="faint" style={{ fontSize: 11.5 }}>{profile?.email || "no email"}</div>
                  </div>
                </div>
                <span className="badge info" style={{ textTransform: "capitalize" }}>{membership.role}</span>
              </div>
            ))}
            {members.length === 0 && <p>No members found for this workspace.</p>}
          </section>

          <section className="glass-card">
            <h3>Plan limits</h3>
            <div style={{ display: "grid", gap: 8, marginTop: 14 }}>
              {(Object.keys(FEATURE_LABELS) as FeatureKey[]).map((feature) => (
                <div key={feature} className="list-row" style={{ padding: "8px 0" }}>
                  <span className="primary">{FEATURE_LABELS[feature]}</span>
                  <span className="secondary" style={{ color: "#d8d8d8" }}>
                    {feature === "mcp_access" || feature === "premium_models" ? (plan.limits[feature] > 0 ? "Included" : "Not included") : plan.limits[feature].toLocaleString("en-IN")}
                  </span>
                </div>
              ))}
            </div>
            <Link href="/dashboard/billing" className="btn btn-ghost btn-sm" style={{ marginTop: 16 }}>
              Manage plan <ArrowUpRight size={14} />
            </Link>
          </section>
          <section className="glass-card">
            <h3>Entitlements & feature flags</h3>
            <p>See every feature resolved for this workspace, including the policy source (plan, override, rollout, kill switch and user overrides).</p>
            <Link href="/dashboard/features" className="btn btn-ghost btn-sm" style={{ marginTop: 12 }}>
              View effective entitlements <ArrowUpRight size={14} />
            </Link>
            <br />
            <Link href="/dashboard/domains/managed" className="btn btn-ghost btn-sm" style={{ marginTop: 8 }}>
              Managed domains & SSL <ArrowUpRight size={14} />
            </Link>
            <br />
            <Link href="/dashboard/domains/cloudflare" className="btn btn-ghost btn-sm" style={{ marginTop: 8 }}>
              Cloudflare security <ArrowUpRight size={14} />
            </Link>
          </section>
        </div>
      </div>

      <WorkspaceTools
        initialFolders={folders}
        initialWidgets={widgets}
        projects={projects.map((p) => ({ id: p.id, name: p.name }))}
        initialMembers={workspaceMembers.members}
        initialRoles={workspaceMembers.roles}
        canManage={auth.role !== "member"}
      />
    </>
  );
}
