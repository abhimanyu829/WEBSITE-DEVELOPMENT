import { getStore, nowIso, templateSnapshotFromRow } from "@getlayers/db";
import { AppError, type AuthContext, type ProjectRow, type TemplateVersionRow } from "@getlayers/shared";
import { assertEditorIdentifier, ensureEditorWorkspace, type EditorWorkspaceRow } from "./access";

export interface EditorWorkspaceSummary {
  project: ProjectRow;
  workspace: {
    id: string;
    ownerUserId: string | null;
    templateId: string | null;
    templateVersion: number | null;
    templateVersionId: string | null;
    templateSnapshotHash: string | null;
    status: string;
  };
}

function toSummary(project: ProjectRow, workspace: EditorWorkspaceRow): EditorWorkspaceSummary {
  return {
    project,
    workspace: {
      id: workspace.id,
      ownerUserId: workspace.owner_user_id ?? null,
      templateId: workspace.template_id ?? null,
      templateVersion: workspace.template_version ?? project.source_template_version ?? null,
      templateVersionId: workspace.template_version_id ?? null,
      templateSnapshotHash: workspace.template_snapshot_hash ?? project.source_template_hash ?? null,
      status: workspace.status ?? "active",
    },
  };
}

export async function listEditorWorkspaces(auth: AuthContext): Promise<EditorWorkspaceSummary[]> {
  const store = getStore();
  const rows = await store.list<EditorWorkspaceRow>(
    "editor_workspaces",
    { org_id: auth.orgId, owner_user_id: auth.userId, status: "active" },
    { orderBy: "created_at", ascending: false, limit: 100 },
  );
  const out: EditorWorkspaceSummary[] = [];
  for (const workspace of rows) {
    const project = await store.getProject(String(workspace.project_id));
    if (!project || project.org_id !== auth.orgId || project.status === "archived") continue;
    out.push(toSummary(project, workspace));
  }
  return out;
}

/**
 * Creates an independent per-user workspace cloned from the immutable latest
 * published template version. Another user cloning the same template receives
 * a separate project, file set, workspace record and template snapshot binding.
 */
export async function createEditorWorkspace(
  auth: AuthContext,
  input: { templateId: string; name?: string },
): Promise<{ summary: EditorWorkspaceSummary; templateVersion: number | null; templateSnapshotHash: string | null }> {
  const templateId = assertEditorIdentifier(input.templateId, "Template id");
  const store = getStore();
  const template = await store.getTemplate(templateId);
  if (!template || !template.is_published) throw new AppError("NOT_FOUND", "Template not found or not published.", 404);
  if (auth.role === "member" && template.tier !== "free") {
    // Existing plan/tier rules still apply through createProjectFromTemplate; this guard keeps member clones explicit.
    const org = await store.requireOrg(auth.orgId);
    const planRank: Record<string, number> = { free: 0, pro: 1, enterprise: 2 };
    if ((planRank[org.plan] ?? 0) < (planRank[template.tier] ?? 0)) {
      throw new AppError("ENTITLEMENT_REQUIRED", `The ${template.title} template requires a higher plan.`, 402);
    }
  }
  const project = await store.createProjectFromTemplate({
    orgId: auth.orgId,
    userId: auth.userId,
    templateId,
    ...(input.name?.trim() ? { name: input.name.trim().slice(0, 120) } : {}),
  });
  const workspace = await ensureEditorWorkspace(auth, project);
  await store.updateRows("editor_workspaces", { id: workspace.id }, { updated_at: nowIso() });
  await store.writeAudit({
    org_id: auth.orgId,
    actor_user_id: auth.userId,
    action: "editor.workspace.created",
    resource_type: "project",
    resource_id: project.id,
    metadata: {
      templateId: template.id,
      templateVersion: workspace.template_version,
      templateSnapshotHash: workspace.template_snapshot_hash,
      ownerUserId: auth.userId,
    },
  });
  return {
    summary: toSummary(project, workspace),
    templateVersion: workspace.template_version ?? null,
    templateSnapshotHash: workspace.template_snapshot_hash ?? null,
  };
}

export interface TemplateVersionView {
  id: string;
  templateId: string;
  version: number;
  buildStatus: string;
  contentHash: string;
  frozenAt: string;
  fileCount: number;
  files: Array<{ path: string; sha256: string; bytes: number }>;
}

export async function listTemplateVersionViews(templateIdInput: string): Promise<TemplateVersionView[]> {
  const templateId = assertEditorIdentifier(templateIdInput, "Template id");
  const rows = await getStore().listTemplateVersions(templateId);
  const out: TemplateVersionView[] = [];
  for (const row of rows as TemplateVersionRow[]) {
    const snapshot = templateSnapshotFromRow(row);
    if (!snapshot) continue;
    out.push({
      id: row.id,
      templateId: row.template_id,
      version: row.version,
      buildStatus: row.build_status,
      contentHash: snapshot.contentHash,
      frozenAt: snapshot.frozenAt,
      fileCount: snapshot.files.length,
      files: snapshot.files.map((file) => ({ path: file.path, sha256: file.sha256, bytes: file.bytes })),
    });
  }
  return out;
}

export async function getWorkspaceTemplateSnapshot(auth: AuthContext, workspace: EditorWorkspaceRow): Promise<{ version: number; contentHash: string; files: Array<{ path: string; content: string; sha256: string }> } | null> {
  if (!workspace.template_id || !workspace.template_version) return null;
  const store = getStore();
  const row = workspace.template_version_id
    ? await store.getOne<TemplateVersionRow>("template_versions", { id: workspace.template_version_id, template_id: workspace.template_id })
    : await store.getOne<TemplateVersionRow>("template_versions", { template_id: workspace.template_id, version: workspace.template_version });
  const snapshot = templateSnapshotFromRow(row);
  if (!snapshot) return null;
  if (workspace.template_snapshot_hash && workspace.template_snapshot_hash !== snapshot.contentHash) {
    throw new AppError("CONFLICT", "Workspace template snapshot is inconsistent.", 409, { code: "TEMPLATE_SNAPSHOT_MISMATCH", orgId: auth.orgId });
  }
  return { version: snapshot.version, contentHash: snapshot.contentHash, files: snapshot.files.map((file) => ({ path: file.path, content: file.content, sha256: file.sha256 })) };
}
