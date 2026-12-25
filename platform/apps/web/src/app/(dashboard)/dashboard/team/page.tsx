import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getStore } from "@getlayers/db";
import { formatDate } from "@getlayers/ui";
import { isAppError } from "@getlayers/shared";
import { getAuthContext, isClerkConfigured } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Team" };

export default async function TeamPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const store = getStore();
  const [org, members] = await Promise.all([store.requireOrg(auth.orgId), store.getMemberProfiles(auth.orgId)]);
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Workspace · {org.name}</span>
          <h1>Team.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 620 }}>
            People with access to this workspace. Members, roles and invitations are managed through Clerk Organizations when Clerk is configured; the identity mirror is reconciled every 5 minutes.
          </p>
        </div>
      </div>
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>Members</h3>
            <span className="badge">{members.length} member{members.length === 1 ? "" : "s"}</span>
          </div>
          {members.map(({ membership, profile }) => (
            <div key={membership.user_id} className="list-row">
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <span className="float-avatar">{(profile?.display_name || profile?.email || "U").slice(0, 2).toUpperCase()}</span>
                <div style={{ minWidth: 0 }}>
                  <div className="primary">{profile?.display_name || "Unnamed member"}</div>
                  <div className="faint" style={{ fontSize: 11.5 }}>{profile?.email || "no email"} · joined {formatDate(membership.created_at)}</div>
                </div>
              </div>
              <span className="badge info" style={{ textTransform: "capitalize" }}>{membership.role}</span>
            </div>
          ))}
          {members.length === 0 && <p>No members in the mirror yet. Sign in once or run identity reconciliation.</p>}
        </section>
        <section className="glass-card">
          <h3>Invite & manage roles</h3>
          <p>
            {isClerkConfigured()
              ? "Open the Clerk organization switcher in the top bar or Clerk's organization profile to invite teammates, change roles and remove members. Changes sync to this workspace via webhooks and the reconciliation job."
              : "Clerk keys are not configured, so team management is read-only in demo mode. Add Clerk keys to invite teammates and switch organizations."}
          </p>
          <div className="chip-row" style={{ marginTop: 16 }}>
            <span className="chip">Owner · billing & workspace</span>
            <span className="chip">Admin · members & projects</span>
            <span className="chip">Member · build & deploy</span>
          </div>
          <p className="faint" style={{ fontSize: 12, marginTop: 16 }}>
            Organization switching changes the active workspace claim in your session; server components reload visible projects, usage, MCP keys and deployments for the newly selected organization without a hard refresh.
          </p>
        </section>
      </div>
    </>
  );
}
