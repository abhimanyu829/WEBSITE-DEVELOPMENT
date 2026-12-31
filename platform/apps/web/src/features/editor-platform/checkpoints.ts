import { createHash } from "node:crypto";
import { getStore, nowIso } from "@getlayers/db";
import { isSensitivePath, redactSecrets } from "@getlayers/context-security";
import { AppError, type AuthContext, validateProjectPath } from "@getlayers/shared";
import { requireEditorProject } from "./access";
import { getStudioEngineConfig, studioEngineRequest } from "@/features/studio/engine-client";

export interface CheckpointFile {
  path: string;
  content: string;
  sha256: string;
  bytes: number;
  version: number;
}

export interface CheckpointDiffEntry {
  path: string;
  status: "added" | "modified" | "removed" | "unchanged";
  additions: number;
  deletions: number;
  diff: string;
  truncated: boolean;
}

export interface CheckpointView {
  id: string;
  projectId: string;
  userId: string | null;
  runId: string | null;
  label: string;
  contentHash: string;
  fileCount: number;
  totalBytes: number;
  diffSummary: CheckpointDiffEntry[];
  metadata: Record<string, unknown>;
  createdAt: string;
  created?: boolean;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseCheckpointFiles(value: unknown): CheckpointFile[] {
  if (!Array.isArray(value)) return [];
  const files: CheckpointFile[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.path !== "string" || typeof row.content !== "string") continue;
    if (isSensitivePath(row.path)) continue;
    files.push({
      path: row.path,
      content: row.content,
      sha256: typeof row.sha256 === "string" ? row.sha256 : sha256(row.content),
      bytes: typeof row.bytes === "number" ? row.bytes : Buffer.byteLength(row.content, "utf8"),
      version: typeof row.version === "number" ? row.version : 1,
    });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function snapshotFiles(files: Array<{ path: string; content: string; version?: number }>): CheckpointFile[] {
  return files
    .filter((file) => !isSensitivePath(file.path))
    .map((file) => ({
      path: file.path,
      content: file.content,
      sha256: sha256(file.content),
      bytes: Buffer.byteLength(file.content, "utf8"),
      version: file.version ?? 1,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function contentHash(files: CheckpointFile[]): string {
  return createHash("sha256")
    .update(files.map((file) => `${file.path}:${file.sha256}`).join("\n"))
    .digest("hex");
}

/** Bounded LCS line diff; large files fall back to prefix/suffix summary. */
function lineDiff(before: string, after: string, maxLines = 2000): string {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  if (a.length + b.length > maxLines) {
    const beforeSet = new Set(a);
    const afterSet = new Set(b);
    const removed = a.filter((line) => !afterSet.has(line));
    const added = b.filter((line) => !beforeSet.has(line));
    return [
      ...removed.slice(0, 120).map((line) => `-${line.slice(0, 240)}`),
      ...added.slice(0, 120).map((line) => `+${line.slice(0, 240)}`),
      a.length > 120 || b.length > 120 ? "... diff truncated ..." : "",
    ].filter(Boolean).join("\n");
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? (dp[i + 1]![j + 1] ?? 0) + 1 : Math.max(dp[i + 1]![j] ?? 0, dp[i]![j + 1] ?? 0);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      out.push(`-${(a[i] ?? "").slice(0, 240)}`);
      i += 1;
    } else {
      out.push(`+${(b[j] ?? "").slice(0, 240)}`);
      j += 1;
    }
  }
  while (i < a.length) {
    out.push(`-${(a[i] ?? "").slice(0, 240)}`);
    i += 1;
  }
  while (j < b.length) {
    out.push(`+${(b[j] ?? "").slice(0, 240)}`);
    j += 1;
  }
  return out.slice(0, 400).join("\n");
}

function diffSnapshots(before: CheckpointFile[], after: CheckpointFile[]): CheckpointDiffEntry[] {
  const beforeMap = new Map(before.map((file) => [file.path, file]));
  const afterMap = new Map(after.map((file) => [file.path, file]));
  const paths = Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()])).sort();
  const entries: CheckpointDiffEntry[] = [];
  for (const path of paths) {
    const prev = beforeMap.get(path);
    const next = afterMap.get(path);
    if (!prev && next) {
      const additions = next.content.split(/\r?\n/).length;
      entries.push({ path, status: "added", additions, deletions: 0, diff: redactSecrets(next.content.split(/\r?\n/).slice(0, 120).map((line) => `+${line.slice(0, 240)}`).join("\n")).text, truncated: next.content.length > 12_000 });
    } else if (prev && !next) {
      const deletions = prev.content.split(/\r?\n/).length;
      entries.push({ path, status: "removed", additions: 0, deletions, diff: redactSecrets(prev.content.split(/\r?\n/).slice(0, 120).map((line) => `-${line.slice(0, 240)}`).join("\n")).text, truncated: prev.content.length > 12_000 });
    } else if (prev && next && prev.sha256 !== next.sha256) {
      const rawDiff = lineDiff(prev.content, next.content);
      const redacted = redactSecrets(rawDiff);
      entries.push({
        path,
        status: "modified",
        additions: (rawDiff.match(/^\+/gm) ?? []).length,
        deletions: (rawDiff.match(/^-/gm) ?? []).length,
        diff: redacted.text.slice(0, 24_000),
        truncated: rawDiff.length > 24_000,
      });
    }
  }
  return entries;
}

function rowToView(row: Record<string, unknown>, includeCreated = false): CheckpointView {
  const rawDiff = Array.isArray(row.diff_summary) ? (row.diff_summary as CheckpointDiffEntry[]).slice(0, 100) : [];
  // List views carry change metadata only; full diff text is served by the dedicated diff endpoint.
  const diffSummary: CheckpointDiffEntry[] = rawDiff.map((entry) => ({
    path: entry.path,
    status: entry.status,
    additions: entry.additions,
    deletions: entry.deletions,
    diff: "",
    truncated: entry.truncated,
  }));
  const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? (row.metadata as Record<string, unknown>) : {};
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    userId: typeof row.user_id === "string" ? row.user_id : null,
    runId: typeof row.run_id === "string" ? row.run_id : null,
    label: String(row.label ?? "checkpoint"),
    contentHash: String(row.content_hash ?? ""),
    fileCount: Number(row.file_count ?? 0),
    totalBytes: Number(row.total_bytes ?? 0),
    diffSummary,
    metadata,
    createdAt: String(row.created_at ?? ""),
    ...(includeCreated ? { created: true } : {}),
  };
}

function isCheckpointRow(row: Record<string, unknown> | null): row is Record<string, unknown> {
  return Boolean(row && typeof row.content_hash === "string");
}

export async function createCheckpoint(input: {
  auth: AuthContext;
  projectId: string;
  label?: string;
  runId?: string | null;
  metadata?: Record<string, unknown>;
  force?: boolean;
}): Promise<CheckpointView> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const store = getStore();
  const currentFiles = snapshotFiles((await store.getProjectFiles(project.id)).map((file) => ({ path: file.path, content: file.content, version: file.version })));
  const hash = contentHash(currentFiles);
  const latestRows = await store.list<Record<string, unknown>>(
    "project_workspace_versions",
    { org_id: input.auth.orgId, project_id: project.id },
    { orderBy: "created_at", ascending: false, limit: 1 },
  );
  const latest = latestRows[0] ?? null;
  if (isCheckpointRow(latest) && latest.content_hash === hash && !input.force) {
    return rowToView(latest);
  }
  const previousFiles = isCheckpointRow(latest) ? parseCheckpointFiles(latest.snapshot) : [];
  const diffSummary = diffSnapshots(previousFiles, currentFiles);
  const inserted = await store.insertRow("project_workspace_versions", {
    org_id: input.auth.orgId,
    project_id: project.id,
    user_id: input.auth.userId,
    run_id: input.runId ?? null,
    label: (input.label ?? "checkpoint").slice(0, 80),
    content_hash: hash,
    file_count: currentFiles.length,
    total_bytes: currentFiles.reduce((sum, file) => sum + file.bytes, 0),
    snapshot: currentFiles,
    diff_summary: diffSummary,
    metadata: { ...(input.metadata ?? {}), previousCheckpointId: latest?.id ?? null },
    created_at: nowIso(),
  });
  return rowToView(inserted, true);
}

export async function listCheckpoints(auth: AuthContext, projectId: string, limitInput?: number): Promise<CheckpointView[]> {
  const { project } = await requireEditorProject(auth, projectId);
  const limit = Number.isFinite(Number(limitInput)) ? Math.max(1, Math.min(50, Math.trunc(Number(limitInput)))) : 20;
  const rows = await getStore().list<Record<string, unknown>>("project_workspace_versions", { org_id: auth.orgId, project_id: project.id }, { orderBy: "created_at", ascending: false, limit });
  return rows.map((row) => rowToView(row));
}

async function loadCheckpoint(auth: AuthContext, projectId: string, checkpointId: string): Promise<{ projectId: string; row: Record<string, unknown>; files: CheckpointFile[] }> {
  const { project } = await requireEditorProject(auth, projectId);
  const id = String(checkpointId ?? "").trim();
  if (!id || id.length > 160 || id.includes("/") || id.includes("\\") || id.includes("..")) throw new AppError("VALIDATION_ERROR", "Checkpoint id is invalid.", 400);
  const row = await getStore().getOne<Record<string, unknown>>("project_workspace_versions", { id, org_id: auth.orgId, project_id: project.id });
  if (!row) throw new AppError("NOT_FOUND", "Checkpoint not found.", 404);
  return { projectId: project.id, row, files: parseCheckpointFiles(row.snapshot) };
}

export async function getCheckpointDiff(auth: AuthContext, projectId: string, checkpointId: string): Promise<{ checkpoint: CheckpointView; currentContentHash: string; files: CheckpointDiffEntry[]; comparedTo: "current"; truncated: boolean }> {
  const loaded = await loadCheckpoint(auth, projectId, checkpointId);
  const currentFiles = snapshotFiles((await getStore().getProjectFiles(loaded.projectId)).map((file) => ({ path: file.path, content: file.content, version: file.version })));
  const files = diffSnapshots(loaded.files, currentFiles);
  return {
    checkpoint: rowToView(loaded.row),
    currentContentHash: contentHash(currentFiles),
    files,
    comparedTo: "current",
    truncated: files.some((file) => file.truncated),
  };
}

export async function rollbackCheckpoint(auth: AuthContext, projectId: string, checkpointId: string): Promise<{ restoredFrom: CheckpointView; changed: Array<{ path: string; op: string; summary: string }>; checkpoint: CheckpointView }> {
  const loaded = await loadCheckpoint(auth, projectId, checkpointId);
  const store = getStore();
  await createCheckpoint({ auth, projectId: loaded.projectId, label: "pre-rollback", metadata: { automatic: true } });
  const current = (await store.getProjectFiles(loaded.projectId)).filter((file) => !isSensitivePath(file.path));
  const currentMap = new Map(current.map((file) => [file.path, file]));
  const targetMap = new Map(loaded.files.map((file) => [file.path, file]));
  const operations: Array<{ op: "create_file" | "update_file" | "delete_file"; path: string; content?: string; summary: string }> = [];
  for (const file of loaded.files) {
    let cleanPath: string;
    try {
      cleanPath = validateProjectPath(file.path);
    } catch {
      continue;
    }
    const existing = currentMap.get(cleanPath);
    if (!existing) operations.push({ op: "create_file", path: cleanPath, content: file.content, summary: `Restored ${cleanPath}` });
    else if (existing.content !== file.content) operations.push({ op: "update_file", path: cleanPath, content: file.content, summary: `Restored ${cleanPath}` });
  }
  for (const file of current) {
    if (targetMap.has(file.path)) continue;
    if (file.path === "index.html") continue;
    operations.push({ op: "delete_file", path: file.path, summary: `Removed ${file.path} (not in checkpoint)` });
  }
  let changed: Array<{ path: string; op: string; summary: string }> = [];
  if (operations.length > 0) {
    const applied = await store.applyFileOperations({
      orgId: auth.orgId,
      projectId: loaded.projectId,
      userId: auth.userId,
      promptMessageId: null,
      createdByAi: false,
      operations,
    });
    changed = applied.changed.filter((change) => !isSensitivePath(change.path)).map((change) => ({ path: change.path, op: change.op, summary: change.summary }));
  }
  // Keep sandbox, code index, knowledge and preview state consistent with the rolled-back files.
  try {
    const filesAfter = (await store.getProjectFiles(loaded.projectId)).filter((file) => !isSensitivePath(file.path)).map((file) => ({ path: file.path, content: file.content }));
    const { syncProjectSandbox, indexProjectCode } = await import("@/features/studio/workspace-service");
    await syncProjectSandbox({ projectId: loaded.projectId, orgId: auth.orgId, files: filesAfter }).catch(() => undefined);
    await indexProjectCode({ projectId: loaded.projectId, orgId: auth.orgId, files: filesAfter }).catch(() => undefined);
    const { refreshProjectKnowledge } = await import("./knowledge");
    await refreshProjectKnowledge({ auth, projectId: loaded.projectId }).catch(() => undefined);
  } catch {
    // Best-effort downstream sync; canonical rollback above succeeded.
  }
  const checkpoint = await createCheckpoint({
    auth,
    projectId: loaded.projectId,
    label: "rollback",
    metadata: { rolledBackTo: String(loaded.row.id), targetLabel: String(loaded.row.label ?? "checkpoint") },
    force: true,
  });
  await store.writeAudit({
    org_id: auth.orgId,
    actor_user_id: auth.userId,
    action: "editor.checkpoint.rollback",
    resource_type: "project",
    resource_id: loaded.projectId,
    metadata: { checkpointId: String(loaded.row.id), changedFiles: changed.map((c) => c.path), newCheckpointId: checkpoint.id },
  });
  return { restoredFrom: rowToView(loaded.row), changed, checkpoint };
}

export function captureEdit(auth: AuthContext, projectId: string, editId: string, beforeId?: string) {
  return createCheckpoint({ auth, projectId, force: true, label: beforeId ? "After AI edit" : "Before AI edit",
    metadata: { editId, beforeId: beforeId ?? null } });
}

// Reverse a single contiguous change only when its location is unambiguous.
export function reverseEdit(before: string, after: string, current: string): string | null {
  if (after === current) return before;
  let start = 0, end = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  while (end < Math.min(before.length, after.length) - start && before.at(-1-end) === after.at(-1-end)) end++;
  const changed = after.slice(start, after.length - end);
  if (!changed) return null;
  const pos = current.indexOf(changed);
  if (pos < 0 || current.lastIndexOf(changed) !== pos) return null;
  if (current[pos - 1] !== after[start - 1] || current[pos + changed.length] !== after[start + changed.length]) return null;
  if (current.slice(0, pos) !== after.slice(0, start) && current.slice(pos + changed.length) !== after.slice(start + changed.length)) return null;
  return current.slice(0, pos) + before.slice(start, before.length - end) + current.slice(pos + changed.length);
}

const undoing = new Set<string>();
export async function undoEdit(auth: AuthContext, projectId: string, id: string) {
  if (undoing.has(projectId)) throw new AppError("VALIDATION_ERROR", "Undo already running.", 409);
  undoing.add(projectId);
  try {
    const post = await loadCheckpoint(auth, projectId, id);
    const meta = rowToView(post.row).metadata;
    if (post.row.user_id !== auth.userId || typeof meta.beforeId !== "string" || !meta.editId) throw new AppError("NOT_FOUND", "Edit unavailable.", 404);
    if (meta.undoneAt) throw new AppError("VALIDATION_ERROR", "Already undone.", 409);
    const pre = await loadCheckpoint(auth, projectId, meta.beforeId);
    if (pre.row.user_id !== auth.userId || rowToView(pre.row).metadata.editId !== meta.editId) throw new AppError("NOT_FOUND", "Missing edit pair.", 404);
    const store = getStore();
    const current = snapshotFiles(await store.getProjectFiles(projectId));
    const map = (files: CheckpointFile[]) => new Map(files.map(f => [f.path, f.content]));
    const left = map(pre.files), right = map(post.files), live = map(current);
    const operations: import("@getlayers/shared").AiOperation[] = [];
    for (const path of new Set([...left.keys(), ...right.keys()])) {
      const a = left.get(path), b = right.get(path), c = live.get(path);
      if (a === b) continue;
      const target = b === c ? a : a !== undefined && b !== undefined && c !== undefined ? reverseEdit(a,b,c) : null;
      if (target === null || validateProjectPath(path) !== path || (target === undefined && path === "index.html")) {
        throw new AppError("VALIDATION_ERROR", `Later changes conflict with ${path}. Review History before restoring.`, 409);
      }
      const summary = `Undo ${path}`;
      operations.push(target === undefined ? { op: "delete_file", path, summary } :
        { op: c === undefined ? "create_file" : "update_file", path, content: target, summary });
    }
    if (!operations.length) throw new AppError("VALIDATION_ERROR", "No changes to undo.", 409);
    const guard = await createCheckpoint({ auth, projectId, label: "Before undo", force: true });
    if (guard.contentHash !== contentHash(current)) throw new AppError("VALIDATION_ERROR", "Workspace changed. Retry.", 409);
    await store.applyFileOperations({ projectId, orgId: auth.orgId, userId: auth.userId, promptMessageId: null, createdByAi: false, operations });
    await store.updateRows("project_workspace_versions", { id, org_id: auth.orgId, project_id: projectId }, { metadata: { ...meta, undoneAt: nowIso() } });
    const checkpoint = await createCheckpoint({ auth, projectId, label: "Undo AI edit", force: true, metadata: { undoOf: id } });
    const synced = await syncHistory(auth, projectId);
    return { checkpoint, synced, paths: operations.map(op => op.path) };
  } finally { undoing.delete(projectId); }
}

export async function syncHistory(auth: AuthContext, projectId: string) {
  if (!getStudioEngineConfig()) return true;
  const rows = snapshotFiles(await getStore().getProjectFiles(projectId));
  if (rows.some(f => redactSecrets(f.content).text !== f.content)) return false;
  return studioEngineRequest(auth, { projectId, method: "POST", path: `/api/v1/workspace/${encodeURIComponent(projectId)}/sync`,
    body: { files: Object.fromEntries(rows.map(f => [f.path, f.content])) } }).then(r => r.ok, () => false);
}
