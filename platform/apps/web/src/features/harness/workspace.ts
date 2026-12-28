import { mkdir, lstat, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve, sep } from "node:path";
import { getStore } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import { AppError, validateProjectPath, type AuthContext } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { isIgnoredPath } from "@getlayers/studio-code-intel";

const IGNORED_DIRS = new Set(["node_modules", ".git", ".next", ".turbo", ".data", "harness-state", "harness-tmp", "harness-home", "harness-cache", "coverage", "dist", "build", ".cache", "tmp", ".venv", "__pycache__"]);
const MAX_SYNC_FILES = 500;
const MAX_SYNC_FILE_BYTES = 512 * 1024;
const MAX_SYNC_TOTAL_BYTES = 8 * 1024 * 1024;

export interface WorkspaceMaterializeResult {
  root: string;
  files: number;
  removed: number;
  skipped: number;
}

export interface WorkspaceSyncResult {
  changedPaths: string[];
  filesScanned: number;
  created: number;
  updated: number;
  deleted: number;
}

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function workspaceRootFor(auth: Pick<AuthContext, "orgId" | "userId">, projectId: string): string {
  const configured = readEnv("HARNESS_WORKSPACE_DIR");
  const base = configured ? resolve(configured) : resolve(process.cwd(), ".data", "harness-workspaces");
  const scope = `${auth.orgId}:${projectId}:${auth.userId}`;
  return resolve(base, `ws_${sha(scope).slice(0, 28)}`);
}

export function normalizeWorkspaceRelativePath(input: string): string {
  const raw = String(input ?? "").replace(/\\/g, "/").trim();
  if (!raw || raw === "." || raw === "/workspace" || raw === "/workspace/") return "";
  const withoutPrefix = raw.startsWith("/workspace/") ? raw.slice("/workspace/".length) : raw.replace(/^\/+/, "");
  if (!withoutPrefix) return "";
  if (withoutPrefix.includes("\0") || /(^|\/)\.\.(\/|$)/.test(withoutPrefix)) {
    throw new AppError("VALIDATION_ERROR", "Path traversal is not allowed inside the workspace.", 400, { code: "PATH_INVALID" });
  }
  let clean: string;
  try {
    clean = validateProjectPath(withoutPrefix);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid workspace path.", 400, { code: "PATH_INVALID" });
  }
  if (isSensitivePath(clean)) {
    throw new AppError("FORBIDDEN", "Secret and credential paths are excluded from agent access.", 403, { code: "FILE_EXCLUDED" });
  }
  return clean;
}

export function assertInsideRoot(root: string, candidate: string): void {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(resolvedRoot + sep)) {
    throw new AppError("FORBIDDEN", "Path escapes the authorized workspace.", 403, { code: "PATH_INVALID" });
  }
}

async function assertNoSymlinkComponents(root: string, relativePath: string): Promise<void> {
  if (!relativePath) return;
  const segments = relativePath.split("/").filter(Boolean);
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    assertInsideRoot(root, current);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new AppError("FORBIDDEN", "Symbolic links are not permitted inside the workspace.", 403, { code: "SYMLINK_BLOCKED" });
    } catch (error) {
      if (error instanceof AppError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      throw error;
    }
  }
}

export async function resolveWorkspaceFilePath(root: string, relativeInput: string): Promise<{ relative: string; absolute: string }> {
  const relative = normalizeWorkspaceRelativePath(relativeInput);
  if (!relative) throw new AppError("VALIDATION_ERROR", "A file path is required.", 400);
  await assertNoSymlinkComponents(root, relative);
  const absolute = resolve(root, ...relative.split("/"));
  assertInsideRoot(root, absolute);
  return { relative, absolute };
}

async function ensureDir(root: string, relativeDir: string): Promise<void> {
  const clean = normalizeWorkspaceRelativePath(relativeDir);
  await assertNoSymlinkComponents(root, clean);
  const target = clean ? resolve(root, ...clean.split("/")) : root;
  assertInsideRoot(root, target);
  await mkdir(target, { recursive: true });
}

async function readManifest(root: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(await readFile(resolve(root, "harness-state", "manifest.json"), "utf8")) as unknown;
    if (Array.isArray(parsed)) return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    // no prior manifest
  }
  return [];
}

async function writeManifest(root: string, paths: string[]): Promise<void> {
  const stateDir = resolve(root, "harness-state");
  await mkdir(stateDir, { recursive: true });
  await writeFile(resolve(stateDir, "manifest.json"), JSON.stringify(Array.from(new Set(paths)).sort(), null, 2), "utf8");
}

/** Materializes authorized project files into a per-user workspace directory. */
export async function materializeWorkspace(auth: Pick<AuthContext, "orgId" | "userId">, projectId: string): Promise<WorkspaceMaterializeResult> {
  const store = getStore();
  const root = workspaceRootFor(auth, projectId);
  await mkdir(root, { recursive: true });
  await ensureDir(root, "harness-state");
  await ensureDir(root, "harness-tmp");
  await ensureDir(root, "harness-home");
  const previous = await readManifest(root);
  const files = (await store.getProjectFiles(projectId)).filter((file) => !isSensitivePath(file.path) && !isIgnoredPath(file.path));
  const currentPaths = new Set<string>();
  let written = 0;
  let skipped = 0;
  for (const file of files) {
    if (Buffer.byteLength(file.content, "utf8") > MAX_SYNC_FILE_BYTES || file.content.includes("\u0000")) {
      skipped += 1;
      continue;
    }
    const relative = normalizeWorkspaceRelativePath(file.path);
    if (!relative) {
      skipped += 1;
      continue;
    }
    const target = await resolveWorkspaceFilePath(root, relative);
    await mkdir(dirname(target.absolute), { recursive: true });
    await writeFile(target.absolute, file.content, "utf8");
    currentPaths.add(relative);
    written += 1;
  }
  let removed = 0;
  for (const oldPath of previous) {
    if (currentPaths.has(oldPath)) continue;
    try {
      const target = await resolveWorkspaceFilePath(root, oldPath);
      await rm(target.absolute, { force: true });
      removed += 1;
    } catch {
      // stale manifest entry outside the safe set is ignored
    }
  }
  await writeManifest(root, Array.from(currentPaths));
  return { root, files: written, removed, skipped };
}

async function walkWorkspace(root: string): Promise<Array<{ relative: string; absolute: string; size: number }>> {
  const out: Array<{ relative: string; absolute: string; size: number }> = [];
  async function visit(dir: string, relDir: string, depth: number): Promise<void> {
    if (depth > 12 || out.length >= MAX_SYNC_FILES + 100) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_SYNC_FILES) return;
      if (entry.isSymbolicLink()) continue;
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".harness")) continue;
        await visit(resolve(dir, entry.name), childRel, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (IGNORED_DIRS.has(entry.name) || entry.name === ".DS_Store") continue;
      if (isSensitivePath(childRel) || isIgnoredPath(childRel)) continue;
      const absolute = resolve(dir, entry.name);
      try {
        const info = await lstat(absolute);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        if (info.size > MAX_SYNC_FILE_BYTES) continue;
        out.push({ relative: childRel, absolute, size: info.size });
      } catch {
        // file disappeared
      }
    }
  }
  await visit(root, "", 0);
  return out;
}

/** Persists workspace disk changes back to canonical project_files with versioning. */
export async function syncWorkspaceFromDisk(ctx: { auth: AuthContext; projectId: string; runId?: string | null }): Promise<WorkspaceSyncResult> {
  const store = getStore();
  const root = workspaceRootFor(ctx.auth, ctx.projectId);
  const diskEntries = await walkWorkspace(root);
  if (diskEntries.length > MAX_SYNC_FILES) {
    throw new AppError("VALIDATION_ERROR", `Workspace contains more than ${MAX_SYNC_FILES} syncable files.`, 400);
  }
  const diskFiles = new Map<string, string>();
  let totalBytes = 0;
  for (const entry of diskEntries) {
    if (entry.size > MAX_SYNC_FILE_BYTES) continue;
    const content = await readFile(entry.absolute, "utf8");
    if (content.includes("\u0000")) continue;
    totalBytes += Buffer.byteLength(content, "utf8");
    if (totalBytes > MAX_SYNC_TOTAL_BYTES) throw new AppError("VALIDATION_ERROR", "Workspace changes exceed the sync size limit.", 413);
    diskFiles.set(entry.relative, content);
  }
  const current = (await store.getProjectFiles(ctx.projectId)).filter((file) => !isSensitivePath(file.path));
  const currentMap = new Map(current.map((file) => [file.path, file]));
  const operations: Array<
    | { op: "create_file"; path: string; content: string; summary: string }
    | { op: "update_file"; path: string; content: string; summary: string }
    | { op: "delete_file"; path: string; summary: string }
  > = [];
  let created = 0;
  let updated = 0;
  let deleted = 0;
  for (const [path, content] of diskFiles) {
    const existing = currentMap.get(path);
    if (!existing) {
      operations.push({ op: "create_file", path, content, summary: `Created ${path} from workspace runtime` });
      created += 1;
    } else if (existing.content !== content) {
      operations.push({ op: "update_file", path, content, summary: `Updated ${path} from workspace runtime` });
      updated += 1;
    }
  }
  for (const file of current) {
    if (diskFiles.has(file.path)) continue;
    if (file.path === "site.json" || file.path === "index.html") continue;
    operations.push({ op: "delete_file", path: file.path, summary: `Deleted ${file.path} from workspace runtime` });
    deleted += 1;
  }
  let changedPaths: string[] = [];
  if (operations.length > 0) {
    const applied = await store.applyFileOperations({
      orgId: ctx.auth.orgId,
      projectId: ctx.projectId,
      userId: ctx.auth.userId,
      promptMessageId: null,
      createdByAi: true,
      operations,
    });
    changedPaths = applied.changed.filter((change) => !isSensitivePath(change.path)).map((change) => change.path);
  }
  await writeManifest(root, Array.from(diskFiles.keys()));
  return { changedPaths, filesScanned: diskFiles.size, created, updated, deleted };
}

export async function writeWorkspaceFile(auth: Pick<AuthContext, "orgId" | "userId">, projectId: string, relativePath: string, content: string): Promise<void> {
  const root = workspaceRootFor(auth, projectId);
  await mkdir(root, { recursive: true });
  const target = await resolveWorkspaceFilePath(root, relativePath);
  await mkdir(dirname(target.absolute), { recursive: true });
  await writeFile(target.absolute, content, "utf8");
}

export async function readWorkspaceFile(auth: Pick<AuthContext, "orgId" | "userId">, projectId: string, relativePath: string): Promise<string> {
  const root = workspaceRootFor(auth, projectId);
  const target = await resolveWorkspaceFilePath(root, relativePath);
  return readFile(target.absolute, "utf8");
}

