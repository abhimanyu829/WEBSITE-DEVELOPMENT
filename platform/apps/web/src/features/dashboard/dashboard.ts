import { getStore, nowIso } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { getCreditBalance, listCreditLedger } from "@/features/credits/credits";
import { getReferralDashboard } from "@/features/referrals/referrals";
import { listNotifications, queryActivity, unreadNotificationCount } from "@/features/activity/activity";

export const DASHBOARD_WIDGETS = [
  { id: "projects", title: "Projects", size: "md" },
  { id: "credits", title: "Credit balance", size: "md" },
  { id: "deployments", title: "Recent deployments", size: "md" },
  { id: "referrals", title: "Referral program", size: "md" },
  { id: "activity", title: "Activity", size: "lg" },
  { id: "notifications", title: "Notifications", size: "md" },
  { id: "integrations", title: "Integrations", size: "md" },
  { id: "domains", title: "Domains", size: "md" },
] as const;

export async function getDashboardOverview(orgId: string, userId: string): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const store = getStore();
  const [projects, deployments, creditBalance, ledger, referrals, notifications, unread, activity, recentDeployments, domains, connections] = await Promise.all([
    store.listProjects(orgId),
    store.listDeploymentsForOrg(orgId),
    getCreditBalance(orgId, userId),
    listCreditLedger(orgId, { limit: 10 }),
    getReferralDashboard(orgId, userId),
    listNotifications(orgId, userId, { limit: 10 }),
    unreadNotificationCount(orgId, userId),
    queryActivity(orgId, { limit: 15 }),
    store.list<Record<string, unknown>>("deployments", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 5 }),
    store.listCustomDomains(orgId),
    store.list<Record<string, unknown>>("user_connector_connections", { org_id: orgId }, { limit: 20 }),
  ]);
  return {
    projects: projects.slice(0, 12),
    projectCount: projects.length,
    deploymentCount: deployments.length,
    recentDeployments,
    creditBalance,
    ledger,
    referral: { code: referrals.code.code, referralUrl: referrals.code.referral_url, clicks: referrals.clicks, conversions: referrals.conversions, pendingConversions: referrals.pendingConversions, totalRewardCredits: referrals.totalRewardCredits },
    notifications,
    unreadNotifications: unread,
    activity,
    domainCount: domains.length,
    connectionCount: connections.length,
  };
}

export async function getDashboardWidgetPreferences(orgId: string, userId: string): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const rows = await getStore().list<Record<string, unknown>>("dashboard_widget_preferences", { org_id: orgId, user_id: userId }, { orderBy: "position", ascending: true, limit: 50 });
  const byId = new Map(rows.map((row) => [String(row.widget_id), row]));
  return DASHBOARD_WIDGETS.map((widget, index) => {
    const saved = byId.get(widget.id);
    return {
      widgetId: widget.id,
      title: widget.title,
      size: saved ? String(saved.size ?? widget.size) : widget.size,
      position: saved ? Number(saved.position ?? index) : index,
      visible: saved ? Boolean(saved.visible) : true,
      persisted: Boolean(saved),
    };
  }).sort((a, b) => a.position - b.position);
}

export async function saveDashboardWidgetPreferences(input: { orgId: string; userId: string; widgets: Array<{ widgetId: string; position: number; visible: boolean; size?: string }> }): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const allowed = new Set<string>(DASHBOARD_WIDGETS.map((w) => w.id));
  const store = getStore();
  for (const widget of input.widgets) {
    if (!allowed.has(widget.widgetId)) throw new AppError("VALIDATION_ERROR", `Unknown dashboard widget: ${widget.widgetId}.`, 400);
    const size = widget.size === "sm" || widget.size === "lg" || widget.size === "md" ? widget.size : "md";
    const existing = await store.getOne<Record<string, unknown>>("dashboard_widget_preferences", { org_id: input.orgId, user_id: input.userId, widget_id: widget.widgetId });
    const payload = { position: Math.trunc(widget.position), visible: widget.visible, size, updated_at: nowIso() };
    if (existing) await store.updateRows("dashboard_widget_preferences", { id: existing.id }, payload);
    else await store.insertRow("dashboard_widget_preferences", { org_id: input.orgId, user_id: input.userId, widget_id: widget.widgetId, ...payload });
  }
  return getDashboardWidgetPreferences(input.orgId, input.userId);
}

/* -------------------------------------------------------- Project folders */

export async function listProjectFolders(orgId: string): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const [folders, projects] = await Promise.all([
    getStore().list<Record<string, unknown>>("project_folders", { org_id: orgId }, { orderBy: "name", ascending: true, limit: 200 }),
    getStore().listProjects(orgId),
  ]);
  const projectMeta = new Map(projects.map((p) => [p.id, { id: p.id, name: p.name, slug: p.slug }]));
  return folders.map((folder) => {
    const meta = (folder.metadata ?? {}) as Record<string, unknown>;
    const ids = Array.isArray(meta.projectIds) ? meta.projectIds.map(String) : [];
    return { ...folder, projectIds: ids, projects: ids.map((id) => projectMeta.get(id)).filter(Boolean) };
  });
}

export async function createProjectFolder(input: { orgId: string; userId: string | null; name: string; parentId?: string | null }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const name = input.name.trim();
  if (!name) throw new AppError("VALIDATION_ERROR", "Folder name is required.", 400);
  return getStore().insertRow("project_folders", { org_id: input.orgId, user_id: input.userId, name, parent_id: input.parentId ?? null, metadata: { projectIds: [] } });
}

export async function moveProjectToFolder(input: { orgId: string; projectId: string; folderId: string | null }): Promise<void> {
  await ensureExtensionSeed();
  const store = getStore();
  const project = await store.getProjectForOrg(input.projectId, input.orgId);
  if (project.org_id !== input.orgId) throw new AppError("NOT_FOUND", "Project not found.", 404);
  const folders = await store.list<Record<string, unknown>>("project_folders", { org_id: input.orgId }, { limit: 500 });
  for (const folder of folders) {
    const meta = { ...((folder.metadata ?? {}) as Record<string, unknown>) };
    const current = Array.isArray(meta.projectIds) ? meta.projectIds.map(String) : [];
    const next = folder.id === input.folderId ? Array.from(new Set([...current, input.projectId])) : current.filter((id) => id !== input.projectId);
    if (next.length !== current.length || folder.id === input.folderId) {
      await store.updateRows("project_folders", { id: folder.id }, { metadata: { ...meta, projectIds: next } });
    }
  }
  await store.writeAudit({
    org_id: input.orgId,
    actor_user_id: null,
    action: "project.folder_moved",
    resource_type: "project",
    resource_id: input.projectId,
    metadata: { folderId: input.folderId },
  });
}

export async function renameProjectFolder(input: { orgId: string; folderId: string; name: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const name = input.name.trim();
  if (!name) throw new AppError("VALIDATION_ERROR", "Folder name is required.", 400);
  const store = getStore();
  const folder = await store.getOne<Record<string, unknown>>("project_folders", { id: input.folderId, org_id: input.orgId });
  if (!folder) throw new AppError("NOT_FOUND", "Folder not found.", 404);
  return (await store.updateRows("project_folders", { id: input.folderId }, { name }))[0] ?? folder;
}

export async function deleteProjectFolder(input: { orgId: string; folderId: string; actorUserId: string | null; reason?: string }): Promise<void> {
  await ensureExtensionSeed();
  const store = getStore();
  const folder = await store.getOne<Record<string, unknown>>("project_folders", { id: input.folderId, org_id: input.orgId });
  if (!folder) throw new AppError("NOT_FOUND", "Folder not found.", 404);
  await store.deleteRows("project_folders", { id: input.folderId });
  await store.writeAudit({
    org_id: input.orgId,
    actor_user_id: input.actorUserId,
    action: "project.folder_deleted",
    resource_type: "project_folder",
    resource_id: input.folderId,
    metadata: { name: folder.name, reason: input.reason ?? null },
  });
}

/* ------------------------------------------------------ Workspace members */

const DEFAULT_ROLES: Array<{ key: string; name: string; permissions: string[] }> = [
  { key: "owner", name: "Owner", permissions: ["*"] },
  { key: "admin", name: "Admin", permissions: ["projects.manage", "billing.manage", "members.manage", "deployments.manage", "domains.manage"] },
  { key: "member", name: "Member", permissions: ["projects.create", "projects.edit", "deployments.create"] },
  { key: "viewer", name: "Viewer", permissions: ["projects.read"] },
];

async function ensureWorkspaceRoles(orgId: string): Promise<Array<Record<string, unknown>>> {
  const store = getStore();
  const existing = await store.list<Record<string, unknown>>("workspace_roles", { org_id: orgId }, { limit: 50 });
  if (existing.length > 0) return existing;
  const created: Array<Record<string, unknown>> = [];
  for (const role of DEFAULT_ROLES) {
    created.push(await store.insertRow("workspace_roles", { org_id: orgId, key: role.key, name: role.name, permissions: role.permissions }));
  }
  return created;
}

export async function listWorkspaceMembers(orgId: string): Promise<{ members: Array<Record<string, unknown>>; roles: Array<Record<string, unknown>> }> {
  await ensureExtensionSeed();
  const store = getStore();
  const [roles, rows, profiles] = await Promise.all([
    ensureWorkspaceRoles(orgId),
    store.list<Record<string, unknown>>("workspace_members", { org_id: orgId }, { limit: 200 }),
    store.list<Record<string, unknown>>("profiles", {}, { limit: 1000 }),
  ]);
  const byUser = new Map(profiles.map((p) => [String(p.id), p]));
  const members = rows.map((row) => {
    const profile = byUser.get(String(row.user_id));
    return { ...row, email: profile?.email ?? null, displayName: profile?.display_name ?? null };
  });
  return { members, roles };
}

export async function upsertWorkspaceMember(input: { orgId: string; actorUserId: string | null; userId: string; role: string; status?: "active" | "suspended" | "removed" }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const store = getStore();
  const roles = await ensureWorkspaceRoles(input.orgId);
  if (!roles.some((r) => r.key === input.role)) throw new AppError("VALIDATION_ERROR", "Unknown workspace role.", 400);
  const profile = await store.getProfile(input.userId);
  if (!profile) throw new AppError("NOT_FOUND", "Target user profile not found. They must sign in once before being added to a workspace.", 404);
  const existing = await store.getOne<Record<string, unknown>>("workspace_members", { org_id: input.orgId, user_id: input.userId });
  let row: Record<string, unknown>;
  if (existing) {
    row = (await store.updateRows("workspace_members", { id: existing.id }, { role: input.role, status: input.status ?? "active" }))[0] ?? existing;
  } else {
    row = await store.insertRow("workspace_members", { org_id: input.orgId, user_id: input.userId, role: input.role, status: input.status ?? "active", metadata: {} });
  }
  await store.writeAudit({ org_id: input.orgId, actor_user_id: input.actorUserId, action: "workspace.member_updated", resource_type: "workspace_member", resource_id: String(row.id), metadata: { userId: input.userId, role: input.role } });
  return row;
}

export async function createWorkspaceRole(input: { orgId: string; actorUserId: string | null; key: string; name: string; permissions: string[] }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const key = input.key.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (!key) throw new AppError("VALIDATION_ERROR", "Role key is required.", 400);
  if (key === "owner" || key === "admin" || key === "member" || key === "viewer") {
    throw new AppError("VALIDATION_ERROR", "Built-in workspace role keys cannot be recreated.", 400);
  }
  const permissions = Array.from(new Set(input.permissions.map((permission) => permission.trim()).filter(Boolean)));
  if (!permissions.every((permission) => /^[a-z][a-z0-9_.*-]{1,80}$/i.test(permission))) {
    throw new AppError("VALIDATION_ERROR", "Workspace role permissions are invalid.", 400);
  }
  if (permissions.includes("*")) {
    throw new AppError("FORBIDDEN", "Wildcard permissions are reserved for the owner role.", 403);
  }
  const store = getStore();
  await ensureWorkspaceRoles(input.orgId);
  const existing = await store.getOne<Record<string, unknown>>("workspace_roles", { org_id: input.orgId, key });
  if (existing) throw new AppError("CONFLICT", "A role with this key already exists.", 409);
  const row = await store.insertRow("workspace_roles", { org_id: input.orgId, key, name: input.name.trim() || key, permissions });
  await store.writeAudit({ org_id: input.orgId, actor_user_id: input.actorUserId, action: "workspace.role_created", resource_type: "workspace_role", resource_id: String(row.id), metadata: { key } });
  return row;
}
