import { getStore, nowIso } from "@getlayers/db";
import { getSandboxProvider } from "@getlayers/sandbox";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { redactSecrets } from "@getlayers/context-security";
import {
  buildProjectCodeIndex,
  fileHashRows,
  readProjectFile,
  listProjectFiles,
  grepProjectFiles,
  fileOutline,
  isSensitivePath,
  type ProjectFile,
} from "@getlayers/studio-code-intel";
import {
  autoRecoveryEnabled,
  buildWithSandboxRecovery,
  ensureSandboxBinding,
  getActiveBinding,
  getLatestBinding,
  getPreviewUrlWithRecovery,
  heartbeatBinding,
  isBindingUsable,
  syncCanonicalFiles,
  withSandboxRecovery,
  type SandboxBindingRow,
  type SandboxProviderLike,
  type StudioWorkspaceStore,
} from "@getlayers/studio-workspace";
import { logEvent } from "@/lib/logger";
import { effectiveSandboxLifecycle } from "@/features/editor-platform/sandbox";

export type { SandboxProviderLike } from "@getlayers/studio-workspace";
export function studioAutoRecoveryEnabled(): boolean {
  return autoRecoveryEnabled(readEnv);
}

const MAX_INDEX_SNAPSHOTS_PER_PROJECT = 5;
const ACTIVE_PROJECT_STATUSES = ["draft", "preview_ready", "building", "deployed", "failed"];

function logWorkspaceError(scope: string, error: unknown, extra: Record<string, unknown> = {}): void {
  const raw = error instanceof Error ? error.message : String(error ?? "unknown");
  logEvent("warn", "studio.workspace.error", { scope, error: redactSecrets(raw).text.slice(0, 240), ...extra });
}

export function workspaceStore(): StudioWorkspaceStore {
  return getStore();
}

export function workspaceProvider(): SandboxProviderLike {
  return getSandboxProvider();
}

async function requireProjectInOrg(projectId: string, orgId: string) {
  if (!orgId) throw new AppError("FORBIDDEN", "Workspace context is required.", 403);
  return getStore().getProjectForOrg(projectId, orgId);
}

export async function canonicalProjectFiles(projectId: string, orgId: string): Promise<ProjectFile[]> {
  await requireProjectInOrg(projectId, orgId);
  const files = await getStore().getProjectFiles(projectId);
  return files.filter((file) => !isSensitivePath(file.path)).map((file) => ({ path: file.path, content: file.content }));
}

export async function provisionProjectWorkspace(input: {
  projectId: string;
  orgId: string;
  ttlSeconds?: number;
  timeoutMs?: number;
  provider?: SandboxProviderLike;
  store?: StudioWorkspaceStore;
  files?: ProjectFile[];
}): Promise<SandboxBindingRow> {
  await requireProjectInOrg(input.projectId, input.orgId);
  const storeRef = input.store ?? workspaceStore();
  const files = (input.files ?? (await canonicalProjectFiles(input.projectId, input.orgId))).filter((file) => !isSensitivePath(file.path));
  const lifecycle = effectiveSandboxLifecycle({
    ...(input.ttlSeconds !== undefined ? { ttlSeconds: input.ttlSeconds } : {}),
    timeoutMs: input.timeoutMs ?? 15_000,
  });
  return ensureSandboxBinding({
    store: storeRef,
    provider: input.provider ?? workspaceProvider(),
    projectId: input.projectId,
    orgId: input.orgId,
    canonicalFiles: files,
    ttlSeconds: lifecycle.ttlSeconds,
    timeoutMs: lifecycle.timeoutMs,
  });
}

/** Builds project files in the bound sandbox; 404/expired sandboxes are auto-recovered once. */
export async function buildProjectInSandbox(input: {
  projectId: string;
  orgId: string;
  files: ProjectFile[];
  provider?: SandboxProviderLike;
  store?: StudioWorkspaceStore;
  recoveryEnabled?: boolean;
}): Promise<{ ok: boolean; log: string; issues: string[]; recovered: boolean; sandboxId?: string }> {
  await requireProjectInOrg(input.projectId, input.orgId);
  const storeRef = input.store ?? workspaceStore();
  const provider = input.provider ?? workspaceProvider();
  const canonical = await canonicalProjectFiles(input.projectId, input.orgId);
  // Secret/config files (.env, keys, credentials) are never synced or sent to the sandbox/build.
  const buildFiles = input.files.filter((f) => !isSensitivePath(f.path));
  const enabled = input.recoveryEnabled ?? studioAutoRecoveryEnabled();
  if (!enabled) {
    // Legacy fallback path (feature flag disabled): ephemeral sandbox, no recovery wrapper.
    const handle = await provider.create({ orgId: input.orgId, projectId: input.projectId, ttlSeconds: 1800 });
    try {
      const result = await provider.build(handle.id, buildFiles, { orgId: input.orgId, projectId: input.projectId });
      return { ok: result.ok, log: result.log, issues: result.issues, recovered: false, sandboxId: handle.id };
    } finally {
      await provider.destroy(handle.id).catch((error: unknown) => logWorkspaceError("destroy_ephemeral", error, { projectId: input.projectId }));
    }
  }
  const result = await buildWithSandboxRecovery({
    store: storeRef,
    provider,
    projectId: input.projectId,
    orgId: input.orgId,
    canonicalFiles: canonical,
    files: buildFiles,
    recoveryEnabled: true,
  });
  return { ok: result.ok, log: result.log, issues: result.issues, recovered: result.recovered, sandboxId: result.sandboxId };
}

/** Syncs canonical files into the active sandbox, recovering if the sandbox vanished. */
export async function syncProjectSandbox(input: {
  projectId: string;
  orgId: string;
  files?: ProjectFile[];
  provider?: SandboxProviderLike;
  store?: StudioWorkspaceStore;
}): Promise<{ binding: SandboxBindingRow; recovered: boolean; syncedFiles: number }> {
  await requireProjectInOrg(input.projectId, input.orgId);
  const storeRef = input.store ?? workspaceStore();
  const provider = input.provider ?? workspaceProvider();
  const files = (input.files ?? (await canonicalProjectFiles(input.projectId, input.orgId))).filter((file) => !isSensitivePath(file.path));
  let recovered = false;
  let synced = 0;
  const binding = await withSandboxRecovery({
    store: storeRef,
    provider,
    projectId: input.projectId,
    orgId: input.orgId,
    canonicalFiles: files,
    operation: "sync",
    recoveryEnabled: true,
    fn: async (ctx) => {
      recovered = ctx.recovered;
      const result = await syncCanonicalFiles({ provider, sandboxId: ctx.sandboxId, files, owner: { orgId: input.orgId, projectId: input.projectId } });
      synced = result.syncedFiles;
      return ctx.binding;
    },
  });
  return { binding, recovered, syncedFiles: synced };
}

export interface WorkspaceHealth {
  sandbox: "ready" | "recovering" | "failed";
  preview: "ready" | "recovering" | "failed";
  bindingId: string | null;
  providerKey: string | null;
  lastHealthCheckAt: string | null;
  expiresAt: string | null;
  errorCode: string | null;
  retryable: boolean;
}

export async function getWorkspaceHealth(input: {
  projectId: string;
  orgId: string;
  provider?: SandboxProviderLike;
  store?: StudioWorkspaceStore;
  provisionIfMissing?: boolean;
  hasIndex?: boolean;
  files?: ProjectFile[];
}): Promise<WorkspaceHealth> {
  const storeRef = input.store ?? workspaceStore();
  const provider = input.provider ?? workspaceProvider();
  const project = await requireProjectInOrg(input.projectId, input.orgId);
  const files = input.files ?? (input.hasIndex !== undefined && input.provisionIfMissing !== true ? null : await canonicalProjectFiles(project.id, input.orgId));
  const hasIndex = input.hasIndex ?? (files ? files.some((f) => f.path === "index.html") : false);
  let binding = await getActiveBinding(storeRef, project.id);
  if (!binding || !isBindingUsable(binding)) {
    const latest = await getLatestBinding(storeRef, project.id);
    if (latest && latest.status === "provisioning") {
      return { sandbox: "recovering", preview: "recovering", bindingId: String(latest.id), providerKey: latest.provider_key, lastHealthCheckAt: latest.last_health_check_at ?? null, expiresAt: latest.expires_at ?? null, errorCode: null, retryable: true };
    }
    // GET/health checks are side-effect free unless the caller explicitly opts in.
    if (input.provisionIfMissing === true) {
      try {
        const provisionFiles = files ?? (await canonicalProjectFiles(project.id, input.orgId));
        binding = await provisionProjectWorkspace({ projectId: project.id, orgId: input.orgId, provider, store: storeRef, files: provisionFiles });
      } catch (error) {
        const latestAfter = (await getLatestBinding(storeRef, project.id)) ?? latest;
        return {
          sandbox: "failed",
          preview: "failed",
          bindingId: latestAfter ? String(latestAfter.id) : null,
          providerKey: latestAfter?.provider_key ?? null,
          lastHealthCheckAt: latestAfter?.last_health_check_at ?? null,
          expiresAt: latestAfter?.expires_at ?? null,
          errorCode: error instanceof AppError ? error.code : "SANDBOX_UNAVAILABLE",
          retryable: true,
        };
      }
    } else if (provider.name === "local-html" && hasIndex && (!latest || latest.status !== "failed")) {
      // Built-in in-process local-html sandbox initializes lazily in <5ms on edit;
      // do not block the Studio UI with an infinite "Preparing workspace…" spinner.
      return { sandbox: "recovering", preview: "ready", bindingId: null, providerKey: "local-html", lastHealthCheckAt: latest?.last_health_check_at ?? null, expiresAt: null, errorCode: null, retryable: true };
    } else {
      return { sandbox: "recovering", preview: "recovering", bindingId: latest ? String(latest.id) : null, providerKey: latest?.provider_key ?? null, lastHealthCheckAt: latest?.last_health_check_at ?? null, expiresAt: latest?.expires_at ?? null, errorCode: latest?.error_code ?? null, retryable: true };
    }
  }
  return {
    sandbox: "ready",
    preview: hasIndex ? "ready" : "recovering",
    bindingId: String(binding.id),
    providerKey: binding.provider_key,
    lastHealthCheckAt: binding.last_health_check_at ?? null,
    expiresAt: binding.expires_at ?? null,
    errorCode: null,
    retryable: false,
  };
}

/** Verifies/renews the preview binding before minting a signed preview link. */
export async function preparePreviewBinding(input: {
  projectId: string;
  orgId: string;
  provider?: SandboxProviderLike;
  store?: StudioWorkspaceStore;
}): Promise<{ previewUrl: string | null; recovered: boolean; sandboxId: string | null }> {
  await requireProjectInOrg(input.projectId, input.orgId);
  const storeRef = input.store ?? workspaceStore();
  const provider = input.provider ?? workspaceProvider();
  const files = await canonicalProjectFiles(input.projectId, input.orgId);
  const result = await getPreviewUrlWithRecovery({
    store: storeRef,
    provider,
    projectId: input.projectId,
    orgId: input.orgId,
    canonicalFiles: files,
    recoveryEnabled: true,
  });
  return { previewUrl: result.url, recovered: result.recovered, sandboxId: result.sandboxId || null };
}

export interface CodeIndexResult {
  indexVersion: number;
  totalFiles: number;
  totalBytes: number;
  projectType: string;
  indexId: string;
}

/** Builds and persists project_code_index + project_file_hashes with bounded snapshot retention. */
export async function indexProjectCode(input: {
  projectId: string;
  orgId: string;
  files?: ProjectFile[];
}): Promise<CodeIndexResult> {
  await requireProjectInOrg(input.projectId, input.orgId);
  const db = getStore();
  const files = (input.files ?? (await canonicalProjectFiles(input.projectId, input.orgId))).filter((file) => !isSensitivePath(file.path));
  const previous = await db.list<Record<string, unknown>>("project_code_index", { project_id: input.projectId }, { orderBy: "index_version", ascending: false, limit: 1 });
  const indexVersion = Number(previous[0]?.index_version ?? 0) + 1;
  const index = buildProjectCodeIndex(files, { projectId: input.projectId, indexVersion, generatedAt: nowIso() });
  const row = await db.insertRow("project_code_index", {
    project_id: input.projectId,
    org_id: input.orgId,
    index_version: index.indexVersion,
    generated_at: index.generatedAt,
    total_files: index.totalFiles,
    total_bytes: index.totalBytes,
    languages: index.languages,
    entry_points: index.entryPoints,
    routes: index.routes,
    assets: index.assets,
    symbols: index.symbols,
    file_hashes: index.fileHashes,
    repo_map: index.repoMap,
    metadata: {
      projectType: index.projectType,
      sourceFileCount: index.sourceFiles.length,
      compiledFileCount: index.compiledFiles.length,
      sourceFiles: index.sourceFiles,
      compiledFiles: index.compiledFiles,
      ast: index.ast,
      dependencyGraph: index.dependencyGraph,
      components: index.components,
      layouts: index.layouts,
      stylesheets: index.stylesheets,
      designTokens: index.designTokens,
      databaseModels: index.databaseModels,
      migrations: index.migrations,
      testFiles: index.testFiles,
      envRequirements: index.envRequirements,
      configFiles: index.configFiles,
      authFiles: index.authFiles,
      backendFiles: index.backendFiles,
    },
  });
  const existingHashes = await db.list<Record<string, unknown>>("project_file_hashes", { project_id: input.projectId });
  const existingByPath = new Map(existingHashes.map((r) => [String(r.path), r]));
  const hashRows = fileHashRows(files);
  const currentPaths = new Set(hashRows.map((hashRow) => hashRow.path));
  for (const hashRow of hashRows) {
    const existing = existingByPath.get(hashRow.path);
    if (existing) {
      if (existing.sha256 !== hashRow.sha256) {
        await db.updateRows("project_file_hashes", { id: existing.id }, { sha256: hashRow.sha256, bytes: hashRow.bytes, updated_at: nowIso() });
      }
    } else {
      await db.insertRow("project_file_hashes", { project_id: input.projectId, org_id: input.orgId, path: hashRow.path, sha256: hashRow.sha256, bytes: hashRow.bytes, metadata: {}, updated_at: nowIso() });
    }
  }
  for (const stale of existingHashes) {
    if (!currentPaths.has(String(stale.path))) {
      await db.deleteRows("project_file_hashes", { id: stale.id }).catch((error: unknown) => logWorkspaceError("prune_file_hash", error, { projectId: input.projectId }));
    }
  }
  // Keep only the latest N index snapshots per project to prevent unbounded table growth.
  const snapshots = await db.list<Record<string, unknown>>("project_code_index", { project_id: input.projectId }, { orderBy: "index_version", ascending: false, limit: MAX_INDEX_SNAPSHOTS_PER_PROJECT + 50 });
  for (const old of snapshots.slice(MAX_INDEX_SNAPSHOTS_PER_PROJECT)) {
    await db.deleteRows("project_code_index", { id: old.id }).catch((error: unknown) => logWorkspaceError("prune_code_index", error, { projectId: input.projectId }));
  }
  return { indexVersion, totalFiles: index.totalFiles, totalBytes: index.totalBytes, projectType: index.projectType, indexId: String(row.id) };
}

/**
 * Read-only listing/grep/outline metadata for Studio UI. Raw file contents,
 * numbered source, and match previews are intentionally never returned.
 */
export async function listProjectFilesForUi(input: { projectId: string; orgId: string; path?: string | null; grep?: string | null }) {
  const store = getStore();
  const project = await store.getProjectForOrg(input.projectId, input.orgId);
  const files = (await store.getProjectFiles(project.id))
    .filter((f) => !isSensitivePath(f.path))
    .map((f) => ({ path: f.path, content: f.content, version: f.version, updated_at: f.updated_at }));
  const entries = listProjectFiles(files, {});
  if (input.grep) {
    const pattern = String(input.grep).slice(0, 121);
    const result = grepProjectFiles(files, { pattern: pattern.slice(0, 120), maxResults: 60 });
    return {
      projectId: project.id,
      files: entries,
      matches: result.matches.map((match) => ({ path: match.path, line: match.line, column: match.column })),
      totalMatches: result.total,
      truncated: result.truncated,
    };
  }
  if (input.path) {
    const read = readProjectFile(files, input.path, { maxBytes: 8_000 });
    const outline = fileOutline(files, read.path);
    return {
      projectId: project.id,
      files: entries,
      file: {
        path: read.path,
        bytes: read.bytes,
        truncated: read.truncated,
        totalLines: read.totalLines,
        version: files.find((f) => f.path === read.path)?.version ?? null,
        updated_at: files.find((f) => f.path === read.path)?.updated_at ?? null,
      },
      outline,
    };
  }
  return { projectId: project.id, files: entries };
}

// ---------------------------------------------------------------------------
// Worker helpers
// ---------------------------------------------------------------------------

export async function provisionPendingProjectSandboxes(input: { limit?: number } = {}): Promise<{ checked: number; provisioned: number; failed: number }> {
  const db = getStore();
  const limit = Number.isFinite(Number(input.limit)) ? Math.max(1, Math.min(200, Math.trunc(Number(input.limit)))) : 50;
  // Push active-status filtering, ordering and limit into the store query so archived
  // or old tenants cannot starve other workspaces or load every project into memory.
  const projects = await db.list<Record<string, unknown>>(
    "projects",
    { status: ACTIVE_PROJECT_STATUSES },
    { orderBy: "created_at", ascending: false, limit },
  );
  let provisioned = 0;
  let failed = 0;
  let checked = 0;
  for (const project of projects) {
    if (project.status === "archived" || project.archived_at) continue;
    checked += 1;
    const active = await getActiveBinding(workspaceStore(), String(project.id));
    if (active && isBindingUsable(active)) continue;
    try {
      await provisionProjectWorkspace({ projectId: String(project.id), orgId: String(project.org_id) });
      await indexProjectCode({ projectId: String(project.id), orgId: String(project.org_id) });
      provisioned += 1;
    } catch (error) {
      failed += 1;
      logWorkspaceError("provision_pending", error, { projectId: String(project.id) });
    }
  }
  return { checked, provisioned, failed };
}

export async function heartbeatActiveSandboxes(input: { ttlSeconds?: number; limit?: number; provider?: SandboxProviderLike } = {}): Promise<{ extended: number; expired: number; failed: number }> {
  const db = getStore();
  const provider = input.provider ?? workspaceProvider();
  const limit = Number.isFinite(Number(input.limit)) ? Math.max(1, Math.min(200, Math.trunc(Number(input.limit)))) : 200;
  const bindings = await db.list<Record<string, unknown>>("project_sandbox_bindings", { status: ["ready", "degraded"] }, { orderBy: "expires_at", ascending: true, limit });
  let extended = 0;
  let expired = 0;
  let failed = 0;
  const destroyExpired = async (sandboxId: unknown, projectId: string) => {
    if (typeof sandboxId !== "string" || !sandboxId) return;
    try {
      await provider.destroy(sandboxId);
    } catch (error) {
      failed += 1;
      logWorkspaceError("destroy_expired_sandbox", error, { projectId });
    }
  };
  for (const binding of bindings) {
    const projectId = String(binding.project_id);
    const project = await db.getProject(projectId);
    const bindingExpires = binding.expires_at ? Date.parse(String(binding.expires_at)) : Number.NaN;
    const bindingIsExpired = Number.isFinite(bindingExpires) && bindingExpires <= Date.now();
    if (!project || project.status === "archived" || bindingIsExpired) {
      await db.updateRows("project_sandbox_bindings", { id: binding.id }, { status: "expired", updated_at: nowIso() });
      await destroyExpired(binding.provider_sandbox_id, projectId);
      expired += 1;
      continue;
    }
    const updated = project.updated_at ? Date.parse(String(project.updated_at)) : 0;
    const active = Number.isFinite(updated) && updated > Date.now() - 30 * 60 * 1000;
    if (active) {
      await heartbeatBinding({ store: workspaceStore(), projectId, ...(input.ttlSeconds !== undefined ? { ttlSeconds: input.ttlSeconds } : {}) });
      extended += 1;
    } else {
      await db.updateRows("project_sandbox_bindings", { id: binding.id }, { status: "expired", updated_at: nowIso() });
      await destroyExpired(binding.provider_sandbox_id, projectId);
      expired += 1;
    }
  }
  return { extended, expired, failed };
}

export async function rebuildStaleProjectIndexes(input: { limit?: number } = {}): Promise<{ checked: number; rebuilt: number; failed: number }> {
  const db = getStore();
  const limit = Number.isFinite(Number(input.limit)) ? Math.max(1, Math.min(200, Math.trunc(Number(input.limit)))) : 50;
  const projects = await db.list<Record<string, unknown>>(
    "projects",
    { status: ACTIVE_PROJECT_STATUSES },
    { orderBy: "updated_at", ascending: false, limit },
  );
  let rebuilt = 0;
  let checked = 0;
  let failed = 0;
  for (const project of projects) {
    checked += 1;
    const projectId = String(project.id);
    const orgId = String(project.org_id);
    try {
      const files = await canonicalProjectFiles(projectId, orgId);
      const latest = await db.list<Record<string, unknown>>("project_code_index", { project_id: projectId }, { orderBy: "index_version", ascending: false, limit: 1 });
      const previousHashes: Record<string, string> = {};
      if (latest[0]?.file_hashes && typeof latest[0].file_hashes === "object" && !Array.isArray(latest[0].file_hashes)) {
        for (const [key, value] of Object.entries(latest[0].file_hashes)) {
          if (typeof value === "string") previousHashes[key] = value;
        }
      }
      const current = buildProjectCodeIndex(files, { projectId });
      const changed = Object.keys(current.fileHashes).some((path) => previousHashes[path] !== current.fileHashes[path]) || Object.keys(previousHashes).some((path) => !(path in current.fileHashes));
      const projectUpdated = Date.parse(String(project.updated_at ?? ""));
      const indexGenerated = Date.parse(String(latest[0]?.generated_at ?? ""));
      const staleByTime = !Number.isFinite(indexGenerated) || (Number.isFinite(projectUpdated) && projectUpdated > indexGenerated);
      if (!latest[0] || changed || staleByTime) {
        await indexProjectCode({ projectId, orgId, files });
        rebuilt += 1;
      }
    } catch (error) {
      failed += 1;
      logWorkspaceError("rebuild_index", error, { projectId });
    }
  }
  return { checked, rebuilt, failed };
}
