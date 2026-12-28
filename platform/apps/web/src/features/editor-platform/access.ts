import { getStore, nowIso } from "@getlayers/db";
import { AppError, type AuthContext, type ProjectRow } from "@getlayers/shared";

export interface EditorWorkspaceRow extends Record<string, unknown> {
  id: string;
  org_id: string;
  project_id: string;
  owner_user_id: string | null;
  template_id: string | null;
  template_version_id: string | null;
  template_version: number | null;
  template_snapshot_hash: string | null;
  status: "active" | "archived";
}

export interface EditorProjectContext {
  project: ProjectRow;
  workspace: EditorWorkspaceRow | null;
}

/** Validates route identifiers before any lookup to reject traversal/debug probes. */
export function assertEditorIdentifier(value: unknown, label: string): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || raw.length > 160) throw new AppError("VALIDATION_ERROR", `${label} is invalid.`, 400);
  if (/[\u0000-\u001f\u007f]/.test(raw) || raw.includes("/") || raw.includes("\\") || raw.includes("..")) {
    throw new AppError("VALIDATION_ERROR", `${label} is invalid.`, 400);
  }
  return raw;
}

function workspaceOwner(workspace: EditorWorkspaceRow | null, project: ProjectRow): string | null {
  if (workspace && typeof workspace.owner_user_id === "string" && workspace.owner_user_id) return workspace.owner_user_id;
  return project.created_by ?? null;
}

function assertOwner(auth: AuthContext, ownerUserId: string | null): void {
  if (!ownerUserId) return;
  if (ownerUserId === auth.userId) return;
  if (auth.isPlatformAdmin) return;
  throw new AppError("FORBIDDEN", "You do not have access to this editor workspace.", 403, { code: "WORKSPACE_FORBIDDEN" });
}

/**
 * Central server-side authorization for every upgraded editor endpoint.
 * Enforces tenant scope through getProjectForOrg and per-user workspace
 * ownership (workspaces are independent even within the same organization).
 */
export async function requireEditorProject(auth: AuthContext, projectIdInput: string): Promise<EditorProjectContext> {
  const projectId = assertEditorIdentifier(projectIdInput, "Project id");
  if (!auth.orgId || !auth.userId) throw new AppError("UNAUTHENTICATED", "Sign in to continue.", 401);
  const store = getStore();
  const project = await store.getProjectForOrg(projectId, auth.orgId);
  const workspace = await store.getOne<EditorWorkspaceRow>("editor_workspaces", { project_id: project.id, org_id: auth.orgId });
  if (workspace && workspace.status === "archived") {
    throw new AppError("NOT_FOUND", "Project not found.", 404);
  }
  assertOwner(auth, workspaceOwner(workspace, project));
  return { project, workspace };
}

/** Creates the per-user workspace record lazily for legacy projects. */
export async function ensureEditorWorkspace(auth: AuthContext, project: ProjectRow, existing?: EditorWorkspaceRow | null): Promise<EditorWorkspaceRow> {
  if (existing) {
    assertOwner(auth, workspaceOwner(existing, project));
    return existing;
  }
  assertOwner(auth, project.created_by ?? null);
  const store = getStore();
  const found = await store.getOne<EditorWorkspaceRow>("editor_workspaces", { project_id: project.id, org_id: auth.orgId });
  if (found) {
    assertOwner(auth, workspaceOwner(found, project));
    return found;
  }
  const inserted = await store.insertRow("editor_workspaces", {
    org_id: auth.orgId,
    project_id: project.id,
    owner_user_id: project.created_by ?? auth.userId,
    template_id: project.template_id ?? null,
    template_version: project.source_template_version ?? null,
    template_snapshot_hash: project.source_template_hash ?? null,
    status: "active",
    metadata: {},
    updated_at: nowIso(),
  });
  return inserted as unknown as EditorWorkspaceRow;
}

export function isEditorWorkspaceOwner(auth: AuthContext, workspace: EditorWorkspaceRow | null, project: ProjectRow): boolean {
  const owner = workspaceOwner(workspace, project);
  return !owner || owner === auth.userId || auth.isPlatformAdmin;
}
