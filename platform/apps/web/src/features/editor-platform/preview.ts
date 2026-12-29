import { createHash } from "node:crypto";
import { getStore, nowIso } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import type { AuthContext } from "@getlayers/shared";
import { createSignedPreviewUrl } from "@/lib/preview-token";
import { getWorkspaceHealth, preparePreviewBinding, syncProjectSandbox } from "@/features/studio/workspace-service";
import { requireEditorProject } from "./access";
import { acquireWorkspaceLock, releaseWorkspaceLock } from "./locks";

export interface PreviewHealthView {
  projectId: string;
  sandbox: "ready" | "recovering" | "failed";
  preview: "ready" | "recovering" | "failed";
  bindingId: string | null;
  providerKey: string | null;
  previewUrlOk: boolean;
  previewUrlChecked: boolean;
  projectVersion: string;
  fileCount: number;
  hasEntry: boolean;
  errorCode: string | null;
  retryable: boolean;
  expiresAt: string | null;
  checkedAt: string;
}

export async function projectContentVersion(projectId: string): Promise<{ hash: string; fileCount: number; hasEntry: boolean }> {
  const files = (await getStore().getProjectFiles(projectId)).filter((file) => !isSensitivePath(file.path));
  const hash = createHash("sha256")
    .update(files.map((file) => `${file.path}:${createHash("sha256").update(file.content).digest("hex")}`).sort().join("\n"))
    .digest("hex");
  return {
    hash,
    fileCount: files.length,
    hasEntry: files.some((file) => file.path === "index.html") || files.some((file) => file.path === "package.json"),
  };
}

export function isSafePreviewUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== "string") return false;
  const value = url.trim();
  if (!value || value.length > 2048) return false;
  if (value.startsWith("/") && !value.startsWith("//")) return true;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.|169\.254\.|0\.)/.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

export async function checkPreviewHealth(input: { auth: AuthContext; projectId: string; provisionIfMissing?: boolean; previewUrl?: string | null }): Promise<PreviewHealthView> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const store = getStore();
  const version = await projectContentVersion(project.id);
  const workspace = await getWorkspaceHealth({
    projectId: project.id,
    orgId: input.auth.orgId,
    provisionIfMissing: input.provisionIfMissing === true,
  });
  const bindings = await store.list<Record<string, unknown>>(
    "project_sandbox_bindings",
    { project_id: project.id, org_id: input.auth.orgId, status: ["ready", "degraded"] },
    { orderBy: "created_at", ascending: false, limit: 1 },
  );
  const activeBinding = bindings[0] ?? null;
  const bindingId = activeBinding ? String(activeBinding.id) : workspace.bindingId;
  const providerKey = activeBinding ? String(activeBinding.provider_key ?? "") || null : workspace.providerKey;
  const expiresAt = typeof activeBinding?.expires_at === "string" ? activeBinding.expires_at : workspace.expiresAt;
  const bindingExpired = Boolean(expiresAt && Number.isFinite(Date.parse(expiresAt)) && Date.parse(expiresAt) <= Date.now());
  const hasBinding = Boolean(activeBinding?.provider_sandbox_id) && !bindingExpired;
  let previewState: PreviewHealthView["preview"] = "recovering";
  if (workspace.sandbox === "failed") previewState = "failed";
  else if (workspace.sandbox === "ready" && hasBinding && version.hasEntry) previewState = "ready";
  else if (workspace.sandbox === "recovering") previewState = "recovering";
  else if (workspace.sandbox === "ready" && !version.hasEntry) previewState = "failed";
  const candidateUrl = typeof input.previewUrl === "string" && input.previewUrl ? input.previewUrl : project.preview_url;
  const previewUrlChecked = typeof input.previewUrl === "string" && input.previewUrl.length > 0;
  const previewUrlOk = previewUrlChecked ? isSafePreviewUrl(candidateUrl) : previewState === "ready";
  if (previewUrlChecked && !previewUrlOk) previewState = "failed";
  const checkedAt = nowIso();
  const health: PreviewHealthView = {
    projectId: project.id,
    sandbox: workspace.sandbox,
    preview: previewState,
    bindingId,
    providerKey,
    previewUrlOk,
    previewUrlChecked,
    projectVersion: version.hash,
    fileCount: version.fileCount,
    hasEntry: version.hasEntry,
    errorCode: workspace.errorCode,
    retryable: workspace.retryable || previewState === "failed",
    expiresAt,
    checkedAt,
  };
  await store.insertRow("editor_preview_health_checks", {
    org_id: input.auth.orgId,
    project_id: project.id,
    user_id: input.auth.userId,
    sandbox_state: health.sandbox,
    preview_state: health.preview,
    preview_url_ok: health.previewUrlOk,
    project_version: health.projectVersion,
    details: {
      bindingId: health.bindingId,
      providerKey: health.providerKey,
      fileCount: health.fileCount,
      hasEntry: health.hasEntry,
      previewUrlChecked: health.previewUrlChecked,
      errorCode: health.errorCode,
    },
    checked_at: checkedAt,
  });
  // Keep only the latest 50 health checks per project.
  const history = await store.list<Record<string, unknown>>("editor_preview_health_checks", { project_id: project.id }, { orderBy: "checked_at", ascending: false, limit: 100 });
  for (const stale of history.slice(50)) await store.deleteRows("editor_preview_health_checks", { id: stale.id }).catch(() => 0);
  return health;
}

export async function refreshWorkspacePreview(input: { auth: AuthContext; projectId: string }): Promise<{
  projectId: string;
  refreshedAt: string;
  previewUrl: string | null;
  signedPreview: { url: string; expiresAt: string };
  projectVersion: string;
  versionConfirmed: boolean;
  recovered: boolean;
  health: PreviewHealthView;
  syncedFiles: number;
}> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const lock = await acquireWorkspaceLock({ auth: input.auth, projectId: project.id, lockKey: "workspace", taskType: "preview_refresh", ttlSeconds: 60, allowReuse: false });
  const started = Date.now();
  try {
    const before = await projectContentVersion(project.id);
    const synced = await syncProjectSandbox({ projectId: project.id, orgId: input.auth.orgId });
    const binding = await preparePreviewBinding({ projectId: project.id, orgId: input.auth.orgId });
    const after = await projectContentVersion(project.id);
    const versionConfirmed = before.hash === after.hash;
    const signed = createSignedPreviewUrl(project.id, 900, { orgId: input.auth.orgId, userId: input.auth.userId });
    const health = await checkPreviewHealth({
      auth: input.auth,
      projectId: project.id,
      previewUrl: binding.previewUrl ?? null,
    });
    if (binding.previewUrl && !isSafePreviewUrl(binding.previewUrl)) {
      health.preview = "failed";
      health.previewUrlOk = false;
      health.retryable = true;
    }
    await getStore().insertRow("editor_performance_metrics", {
      org_id: input.auth.orgId,
      project_id: project.id,
      metric_key: "preview.refresh",
      metric_value: Date.now() - started,
      unit: "ms",
      metadata: { recovered: synced.recovered || binding.recovered, syncedFiles: synced.syncedFiles, versionConfirmed },
    });
    await getStore().writeAudit({
      org_id: input.auth.orgId,
      actor_user_id: input.auth.userId,
      action: "editor.preview.refreshed",
      resource_type: "project",
      resource_id: project.id,
      metadata: { recovered: synced.recovered || binding.recovered, syncedFiles: synced.syncedFiles, projectVersion: after.hash, versionConfirmed },
    });
    return {
      projectId: project.id,
      refreshedAt: nowIso(),
      previewUrl: binding.previewUrl ?? null,
      signedPreview: signed,
      projectVersion: after.hash,
      versionConfirmed,
      recovered: synced.recovered || binding.recovered,
      health,
      syncedFiles: synced.syncedFiles,
    };
  } finally {
    await releaseWorkspaceLock({ auth: input.auth, projectId: project.id, lockId: lock.id }).catch(() => undefined);
  }
}
