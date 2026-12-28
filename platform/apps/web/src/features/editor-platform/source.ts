import { createHash } from "node:crypto";
import { getStore, templateSnapshotFromRow } from "@getlayers/db";
import { isSensitivePath, redactSecrets } from "@getlayers/context-security";
import { AppError, validateProjectPath, type AuthContext, type TemplateVersionRow } from "@getlayers/shared";
import { grepProjectFiles, isIgnoredPath, readProjectFile, sha256 } from "@getlayers/studio-code-intel";
import { requireEditorProject, type EditorWorkspaceRow } from "./access";

export interface SourceTreeNode {
  name: string;
  path: string;
  type: "file" | "folder";
  children?: SourceTreeNode[];
  bytes?: number;
  version?: number;
  updatedAt?: string;
  language?: string;
  changed?: boolean;
}

export interface SourceFileMeta {
  path: string;
  bytes: number;
  lines: number;
  version: number;
  updatedAt: string;
  sha256: string;
  language: string;
  changed: boolean;
}

export interface SourceLine {
  number: number;
  text: string;
}

const EXTENSION_LANGUAGE: Record<string, string> = {
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  tsx: "tsx",
  json: "json",
  md: "markdown",
  sql: "sql",
  prisma: "graphql",
  yml: "yaml",
  yaml: "yaml",
  py: "python",
  sh: "bash",
  svg: "xml",
  xml: "xml",
  txt: "text",
};

export function languageForPath(path: string): string {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  return EXTENSION_LANGUAGE[ext] ?? "text";
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function templateBaseline(workspace: EditorWorkspaceRow | null): Promise<Map<string, string> | null> {
  if (!workspace || !workspace.template_id || !workspace.template_version) return null;
  const store = getStore();
  const row = workspace.template_version_id
    ? await store.getOne<TemplateVersionRow>("template_versions", { id: workspace.template_version_id, template_id: workspace.template_id })
    : await store.getOne<TemplateVersionRow>("template_versions", { template_id: workspace.template_id, version: workspace.template_version });
  const snapshot = templateSnapshotFromRow(row);
  if (!snapshot) return null;
  return new Map(snapshot.files.map((file) => [file.path, file.sha256]));
}

async function changedPathSet(projectId: string, files: Array<{ path: string; content: string }>, baseline: Map<string, string> | null): Promise<Set<string>> {
  const changed = new Set<string>();
  if (baseline) {
    for (const file of files) {
      const baselineHash = baseline.get(file.path);
      if (!baselineHash || baselineHash !== sha256(file.content)) changed.add(file.path);
    }
    return changed;
  }
  const versions = await getStore().list<Record<string, unknown>>("project_file_versions", { project_id: projectId }, { orderBy: "created_at", ascending: false, limit: 500 });
  for (const version of versions) {
    if (version.created_by_ai === true && typeof version.path === "string") changed.add(version.path);
  }
  return changed;
}

function buildTree(files: SourceFileMeta[]): SourceTreeNode[] {
  interface MutableFolder {
    name: string;
    path: string;
    children: Map<string, MutableFolder | SourceTreeNode>;
  }
  const root = new Map<string, MutableFolder | SourceTreeNode>();
  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
    let level = root;
    let currentPath = "";
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      const isLeaf = index === segments.length - 1;
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      if (isLeaf) {
        level.set(segment, { name: segment, path: file.path, type: "file", bytes: file.bytes, version: file.version, updatedAt: file.updatedAt, language: file.language, changed: file.changed });
      } else {
        let folder = level.get(segment);
        if (!folder || (folder as MutableFolder).children === undefined) {
          folder = { name: segment, path: currentPath, children: new Map() } satisfies MutableFolder;
          level.set(segment, folder);
        }
        level = (folder as MutableFolder).children;
      }
    }
  }
  const toNodes = (map: Map<string, MutableFolder | SourceTreeNode>): SourceTreeNode[] => {
    const folders: SourceTreeNode[] = [];
    const leafFiles: SourceTreeNode[] = [];
    for (const [name, value] of map.entries()) {
      if ("children" in value && value.children instanceof Map) {
        const children = toNodes(value.children);
        folders.push({ name, path: value.path, type: "folder", children });
      } else {
        const node = value as SourceTreeNode;
        leafFiles.push({ ...node, name });
      }
    }
    folders.sort((a, b) => a.name.localeCompare(b.name));
    leafFiles.sort((a, b) => a.name.localeCompare(b.name));
    return [...folders, ...leafFiles];
  };
  return toNodes(root);
}

export async function getSourceTree(input: { auth: AuthContext; projectId: string }): Promise<{
  projectId: string;
  tree: SourceTreeNode[];
  files: SourceFileMeta[];
  changedFiles: string[];
  excludedSensitiveCount: number;
}> {
  const { project, workspace } = await requireEditorProject(input.auth, input.projectId);
  const store = getStore();
  const allFiles = await store.getProjectFiles(project.id);
  const readable = allFiles.filter((file) => !isSensitivePath(file.path) && !isIgnoredPath(file.path));
  const baseline = await templateBaseline(workspace);
  const changed = await changedPathSet(project.id, readable, baseline);
  const files: SourceFileMeta[] = readable
    .map((file) => ({
      path: file.path,
      bytes: Buffer.byteLength(file.content, "utf8"),
      lines: file.content.split(/\r?\n/).length,
      version: file.version ?? 1,
      updatedAt: String(file.updated_at ?? file.created_at ?? ""),
      sha256: sha256(file.content),
      language: languageForPath(file.path),
      changed: changed.has(file.path),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  return {
    projectId: project.id,
    tree: buildTree(files),
    files,
    changedFiles: files.filter((file) => file.changed).map((file) => file.path),
    excludedSensitiveCount: allFiles.filter((file) => isSensitivePath(file.path)).length,
  };
}

export async function getSourceFile(input: {
  auth: AuthContext;
  projectId: string;
  path: string;
  startLine?: number;
  endLine?: number;
  maxBytes?: number;
}): Promise<{
  projectId: string;
  path: string;
  language: string;
  lines: SourceLine[];
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  redacted: boolean;
  redactionKinds: string[];
  version: number | null;
  updatedAt: string | null;
  changed: boolean;
}> {
  const { project, workspace } = await requireEditorProject(input.auth, input.projectId);
  if (isSensitivePath(input.path)) throw new AppError("FORBIDDEN", "This file is excluded from the read-only source explorer by the secret file policy.", 403, { code: "FILE_EXCLUDED" });
  let path: string;
  try {
    path = validateProjectPath(input.path);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid file path.", 400);
  }
  if (isSensitivePath(path)) throw new AppError("FORBIDDEN", "This file is excluded from the read-only source explorer by the secret file policy.", 403, { code: "FILE_EXCLUDED" });
  const store = getStore();
  const allFiles = await store.getProjectFiles(project.id);
  if (allFiles.some((file) => file.path === path && isSensitivePath(file.path))) throw new AppError("FORBIDDEN", "This file is excluded by the secret file policy.", 403);
  const readable = allFiles.filter((file) => !isSensitivePath(file.path)).map((file) => ({ path: file.path, content: file.content }));
  if (!readable.some((file) => file.path === path)) throw new AppError("NOT_FOUND", "File not found in this workspace.", 404);
  const maxBytes = typeof input.maxBytes === "number" && Number.isFinite(input.maxBytes) ? Math.max(256, Math.min(150_000, Math.trunc(input.maxBytes))) : 64_000;
  const read = readProjectFile(readable, path, {
    ...(typeof input.startLine === "number" ? { startLine: input.startLine } : {}),
    ...(typeof input.endLine === "number" ? { endLine: input.endLine } : {}),
    maxBytes,
  });
  const redactedResult = redactSecrets(read.content);
  const lines = redactedResult.text.split(/\r?\n/).map((text, index) => ({ number: read.startLine + index, text }));
  const meta = allFiles.find((file) => file.path === path);
  const baseline = await templateBaseline(workspace);
  let changed = false;
  if (baseline) {
    const baselineHash = baseline.get(path);
    changed = !baselineHash || baselineHash !== sha256(meta?.content ?? "");
  } else if (meta) {
    const versions = await store.list<Record<string, unknown>>("project_file_versions", { project_id: project.id, path }, { orderBy: "created_at", ascending: false, limit: 5 });
    changed = versions.some((version) => version.created_by_ai === true);
  }
  await store.writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: "editor.source.viewed",
    resource_type: "project",
    resource_id: project.id,
    metadata: {
      path,
      startLine: read.startLine,
      endLine: read.endLine,
      lines: lines.length,
      redactions: redactedResult.redactions,
      contentHash: sha256Text(read.content).slice(0, 16),
    },
  });
  return {
    projectId: project.id,
    path,
    language: languageForPath(path),
    lines,
    content: redactedResult.text,
    startLine: read.startLine,
    endLine: read.endLine,
    totalLines: read.totalLines,
    truncated: read.truncated,
    redacted: redactedResult.redactions > 0,
    redactionKinds: redactedResult.kinds,
    version: meta?.version ?? null,
    updatedAt: meta ? String(meta.updated_at ?? "") : null,
    changed,
  };
}

export async function searchSource(input: {
  auth: AuthContext;
  projectId: string;
  query: string;
  glob?: string | undefined;
  maxResults?: number | undefined;
}): Promise<{ projectId: string; query: string; matches: Array<{ path: string; line: number; column: number; preview: string }>; total: number; truncated: boolean; filesMatched: string[] }> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const query = String(input.query ?? "").trim();
  if (!query) throw new AppError("VALIDATION_ERROR", "Search query is required.", 400);
  if (query.length > 120) throw new AppError("VALIDATION_ERROR", "Search query must be 120 characters or fewer.", 400);
  const store = getStore();
  const files = (await store.getProjectFiles(project.id))
    .filter((file) => !isSensitivePath(file.path) && !isIgnoredPath(file.path))
    .map((file) => ({ path: file.path, content: file.content }));
  const result = grepProjectFiles(files, {
    pattern: query,
    ...(input.glob ? { glob: input.glob } : {}),
    maxResults: typeof input.maxResults === "number" && Number.isFinite(input.maxResults) ? Math.max(1, Math.min(100, Math.trunc(input.maxResults))) : 50,
  });
  const matches = result.matches.map((match) => {
    const redacted = redactSecrets(match.preview);
    return { path: match.path, line: match.line, column: match.column, preview: redacted.text.slice(0, 240) };
  });
  return { projectId: project.id, query, matches, total: result.total, truncated: result.truncated, filesMatched: result.filesMatched };
}
