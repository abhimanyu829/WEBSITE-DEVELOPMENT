import { createHash } from "node:crypto";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { isSensitivePath, redactSecrets } from "@getlayers/context-security";
import { AppError, validateProjectPath } from "@getlayers/shared";
import {
  buildProjectCodeIndex,
  fileOutline,
  grepProjectFiles,
  isIgnoredPath,
  readProjectFile,
} from "@getlayers/studio-code-intel";
import { languageForPath } from "@/features/editor-platform/source";
import type { HarnessToolContext, HarnessToolDefinition } from "../types";

const MAX_FILE_BYTES = 250_000;
const MAX_SEARCH_RESULTS = 120;

function safePath(input: unknown, allowEmpty = false): string {
  const raw = typeof input === "string" ? input.trim().replace(/\\/g, "/") : "";
  if (!raw) {
    if (allowEmpty) return "";
    throw new AppError("VALIDATION_ERROR", "A file path is required.", 400);
  }
  if (isSensitivePath(raw)) throw new AppError("FORBIDDEN", "Secret and credential paths are excluded from agent access.", 403, { code: "FILE_EXCLUDED" });
  let clean: string;
  try {
    clean = validateProjectPath(raw);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid project file path.", 400, { code: "PATH_INVALID" });
  }
  if (isSensitivePath(clean) || isIgnoredPath(clean)) throw new AppError("FORBIDDEN", "This path is excluded from agent access.", 403, { code: "PATH_BLOCKED" });
  return clean;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function projectFileMap(ctx: HarnessToolContext): Promise<Map<string, { path: string; content: string; version: number; updated_at: string }>> {
  const files = await getStore().getProjectFiles(ctx.project.id);
  return new Map(
    files
      .filter((file) => !isSensitivePath(file.path))
      .map((file) => [file.path, { path: file.path, content: file.content, version: file.version ?? 1, updated_at: String(file.updated_at ?? "") }]),
  );
}

async function applyWrite(ctx: HarnessToolContext, path: string, content: string, op: "create_file" | "update_file", summary: string): Promise<{ version: number; bytes: number }> {
  if (typeof content !== "string") throw new AppError("VALIDATION_ERROR", "content must be a string.", 400);
  if (content.length > MAX_FILE_BYTES) throw new AppError("VALIDATION_ERROR", `File content exceeds ${MAX_FILE_BYTES} bytes.`, 413, { code: "WRITE_FILE_TOO_LARGE" });
  if (content.includes("\u0000")) throw new AppError("VALIDATION_ERROR", "Binary content is not supported by text file tools.", 400);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("project_files", { project_id: ctx.project.id, path });
  if (op === "create_file" && existing) throw new AppError("CONFLICT", `File ${path} already exists.`, 409);
  if (op === "update_file" && !existing) throw new AppError("NOT_FOUND", `File ${path} does not exist.`, 404);
  const applied = await store.applyFileOperations({
    orgId: ctx.auth.orgId,
    projectId: ctx.project.id,
    userId: ctx.auth.userId,
    promptMessageId: null,
    createdByAi: true,
    operations: [{ op, path, content, summary }],
  });
  void applied;
  const saved = await store.getOne<Record<string, unknown>>("project_files", { project_id: ctx.project.id, path });
  return { version: Number(saved?.version ?? 1), bytes: Buffer.byteLength(content, "utf8") };
}

function buildDiff(before: string, after: string, maxLines = 600): { additions: number; deletions: number; diff: string; truncated: boolean } {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  const max = Math.min(maxLines, 2000);
  const out: string[] = [];
  let additions = 0;
  let deletions = 0;
  if (a.length + b.length > max) {
    const setA = new Set(a);
    const setB = new Set(b);
    for (const line of a) if (!setB.has(line)) { out.push(`-${line.slice(0, 240)}`); deletions += 1; if (out.length >= maxLines) break; }
    if (out.length < maxLines) for (const line of b) if (!setA.has(line)) { out.push(`+${line.slice(0, 240)}`); additions += 1; if (out.length >= maxLines) break; }
    return { additions, deletions, diff: redactSecrets(out.join("\n")).text, truncated: true };
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? (dp[i + 1]![j + 1] ?? 0) + 1 : Math.max(dp[i + 1]![j] ?? 0, dp[i]![j + 1] ?? 0);
    }
  }
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      out.push(`-${(a[i] ?? "").slice(0, 240)}`);
      deletions += 1;
      i += 1;
    } else {
      out.push(`+${(b[j] ?? "").slice(0, 240)}`);
      additions += 1;
      j += 1;
    }
  }
  while (i < a.length) { out.push(`-${(a[i] ?? "").slice(0, 240)}`); deletions += 1; i += 1; }
  while (j < b.length) { out.push(`+${(b[j] ?? "").slice(0, 240)}`); additions += 1; j += 1; }
  const clipped = out.slice(0, maxLines);
  return { additions, deletions, diff: redactSecrets(clipped.join("\n")).text, truncated: out.length > clipped.length };
}

function wildcardMatcher(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`, "i");
}

export function createFilesystemTools(): HarnessToolDefinition[] {
  return [
    {
      id: "workspace_list_files",
      name: "List workspace files",
      description: "List every authorized project file with size and version metadata.",
      category: "filesystem",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ prefix: z.string().max(240).optional() }),
      async execute(input, ctx) {
        const prefix = typeof input.prefix === "string" && input.prefix ? safePath(input.prefix) : "";
        const files = Array.from((await projectFileMap(ctx)).values())
          .filter((file) => !prefix || file.path.startsWith(prefix))
          .map((file) => ({ path: file.path, bytes: Buffer.byteLength(file.content, "utf8"), version: file.version, updatedAt: file.updated_at, language: languageForPath(file.path) }));
        return { summary: `Listed ${files.length} file(s).`, data: { files: files.slice(0, 500), truncated: files.length > 500 } };
      },
    },
    {
      id: "workspace_list_directory",
      name: "List workspace directory",
      description: "List direct files and folders inside a workspace directory.",
      category: "filesystem",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ path: z.string().max(240).optional() }),
      async execute(input, ctx) {
        const dir = typeof input.path === "string" && input.path ? safePath(input.path) : "";
        const files = Array.from((await projectFileMap(ctx)).values());
        const prefix = dir ? `${dir}/` : "";
        const entries = new Map<string, "file" | "folder">();
        for (const file of files) {
          if (!file.path.startsWith(prefix)) continue;
          const rest = file.path.slice(prefix.length);
          if (!rest) continue;
          const [first, ...remainingParts] = rest.split("/");
          if (!first) continue;
          if (remainingParts.length > 0) entries.set(first, "folder");
          else entries.set(first, "file");
        }
        const folderRows = await getStore().list<Record<string, unknown>>("project_folders", { org_id: ctx.auth.orgId }, { limit: 200 });
        for (const row of folderRows) {
          const metadata = row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
          if (metadata.projectId !== ctx.project.id) continue;
          const folderPath = String(metadata.path ?? row.name ?? "");
          if (prefix && !folderPath.startsWith(prefix)) continue;
          const rest = folderPath.slice(prefix.length);
          const first = rest.split("/")[0];
          if (rest && first && !first.includes("/")) entries.set(first, "folder");
        }
        const list = Array.from(entries.entries()).map(([name, type]) => ({ name, type, path: `${prefix}${name}` })).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "folder" ? -1 : 1));
        return { summary: `Directory ${dir || "/"} has ${list.length} entry(ies).`, data: { path: dir || "/", entries: list } };
      },
    },
    {
      id: "workspace_read_file",
      name: "Read workspace file",
      description: "Read an authorized source file (secrets are redacted).",
      category: "filesystem",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ path: z.string().min(1).max(240), maxBytes: z.number().int().min(128).max(200_000).optional() }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const files = Array.from((await projectFileMap(ctx)).values()).map((file) => ({ path: file.path, content: file.content }));
        const read = readProjectFile(files, path, { maxBytes: typeof input.maxBytes === "number" ? input.maxBytes : 64_000 });
        const redacted = redactSecrets(read.content);
        const meta = (await projectFileMap(ctx)).get(path);
        return { summary: `Read ${path} (${read.totalLines} lines).`, data: { path, content: redacted.text, redacted: redacted.redactions > 0, truncated: read.truncated, totalLines: read.totalLines, version: meta?.version ?? null } };
      },
    },
    {
      id: "workspace_read_file_range",
      name: "Read workspace file range",
      description: "Read a line range from an authorized source file.",
      category: "filesystem",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ path: z.string().min(1).max(240), startLine: z.number().int().min(1), endLine: z.number().int().min(1) }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const files = Array.from((await projectFileMap(ctx)).values()).map((file) => ({ path: file.path, content: file.content }));
        const read = readProjectFile(files, path, { startLine: Number(input.startLine), endLine: Number(input.endLine), maxBytes: 120_000 });
        const redacted = redactSecrets(read.numbered);
        return { summary: `Read ${path} lines ${read.startLine}-${read.endLine} of ${read.totalLines}.`, data: { path, numbered: redacted.text, startLine: read.startLine, endLine: read.endLine, totalLines: read.totalLines, truncated: read.truncated } };
      },
    },
    {
      id: "workspace_search_files",
      name: "Search workspace file paths",
      description: "Find files by path wildcard or substring.",
      category: "filesystem",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ pattern: z.string().trim().min(1).max(160) }),
      async execute(input, ctx) {
        const pattern = String(input.pattern);
        const hasWildcard = /[*?]/.test(pattern);
        const matcher = hasWildcard ? wildcardMatcher(pattern) : null;
        const paths = Array.from((await projectFileMap(ctx)).keys()).filter((path) => (matcher ? matcher.test(path) : path.toLowerCase().includes(pattern.toLowerCase()))).slice(0, MAX_SEARCH_RESULTS);
        return { summary: `Found ${paths.length} matching file(s).`, data: { files: paths, truncated: paths.length >= MAX_SEARCH_RESULTS } };
      },
    },
    {
      id: "workspace_search_text",
      name: "Search workspace text",
      description: "Literal text search across authorized project files.",
      category: "filesystem",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ pattern: z.string().trim().min(1).max(120), glob: z.string().max(160).optional(), caseSensitive: z.boolean().optional(), maxResults: z.number().int().min(1).max(200).optional() }),
      async execute(input, ctx) {
        const files = Array.from((await projectFileMap(ctx)).values()).map((file) => ({ path: file.path, content: file.content }));
        const result = grepProjectFiles(files, {
          pattern: String(input.pattern),
          ...(typeof input.glob === "string" && input.glob ? { glob: input.glob } : {}),
          ...(input.caseSensitive === true ? { caseSensitive: true } : {}),
          maxResults: typeof input.maxResults === "number" ? input.maxResults : 80,
        });
        return {
          summary: `Found ${result.total} match(es) in ${result.filesMatched.length} file(s).`,
          data: {
            matches: result.matches.map((match) => ({ path: match.path, line: match.line, column: match.column, preview: redactSecrets(match.preview).text })),
            total: result.total,
            truncated: result.truncated,
            filesMatched: result.filesMatched,
          },
        };
      },
    },
    {
      id: "workspace_search_symbols",
      name: "Search workspace symbols",
      description: "Search exported symbols, components, routes and database models using code intelligence.",
      category: "code_intelligence",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 30_000,
      inputSchema: z.object({ query: z.string().trim().min(1).max(120) }),
      async execute(input, ctx) {
        const query = String(input.query).toLowerCase();
        const files = Array.from((await projectFileMap(ctx)).values()).map((file) => ({ path: file.path, content: file.content }));
        const index = buildProjectCodeIndex(files, { projectId: ctx.project.id });
        const hits: Array<Record<string, unknown>> = [];
        for (const [path, analysis] of Object.entries(index.ast)) {
          for (const symbol of analysis.exports) if (symbol.name.toLowerCase().includes(query)) hits.push({ path, kind: "export", name: symbol.name, detail: symbol.kind });
          for (const component of analysis.components) if (component.toLowerCase().includes(query)) hits.push({ path, kind: "component", name: component });
        }
        for (const [path, symbols] of Object.entries(index.symbols)) {
          for (const [key, values] of Object.entries(symbols)) {
            if (!Array.isArray(values)) continue;
            for (const value of values) if (typeof value === "string" && value.toLowerCase().includes(query)) hits.push({ path, kind: key, name: value });
          }
        }
        for (const route of index.routes) if (route.path.toLowerCase().includes(query) || route.file.toLowerCase().includes(query)) hits.push({ path: route.file, kind: "route", name: route.path });
        for (const model of index.databaseModels) if (model.toLowerCase().includes(query)) hits.push({ path: "database", kind: "model", name: model });
        return { summary: `Found ${hits.length} symbol match(es).`, data: { hits: hits.slice(0, 120), total: hits.length } };
      },
    },
    {
      id: "workspace_get_file_metadata",
      name: "Get file metadata",
      description: "Return metadata about a project file without exposing secret values.",
      category: "filesystem",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ path: z.string().min(1).max(240) }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const file = (await projectFileMap(ctx)).get(path);
        if (!file) return { summary: `File ${path} does not exist.`, data: { path, exists: false } };
        return {
          summary: `Metadata for ${path}.`,
          data: {
            path,
            exists: true,
            bytes: Buffer.byteLength(file.content, "utf8"),
            lines: file.content.split(/\r?\n/).length,
            sha256: sha256(file.content),
            version: file.version,
            updatedAt: file.updated_at,
            language: languageForPath(path),
          },
        };
      },
    },
    {
      id: "workspace_create_file",
      name: "Create workspace file",
      description: "Create a new authorized file in the workspace with version history.",
      category: "filesystem",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 15_000,
      inputSchema: z.object({ path: z.string().min(1).max(240), content: z.string().max(MAX_FILE_BYTES), summary: z.string().max(200).optional() }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const saved = await applyWrite(ctx, path, String(input.content), "create_file", typeof input.summary === "string" && input.summary ? input.summary : `Created ${path}`);
        return { summary: `Created ${path} (${saved.bytes} bytes, v${saved.version}).`, data: { path, version: saved.version }, changedPaths: [path] };
      },
    },
    {
      id: "workspace_write_file",
      name: "Write workspace file",
      description: "Create or update an authorized workspace file with version history.",
      category: "filesystem",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 15_000,
      inputSchema: z.object({ path: z.string().min(1).max(240), content: z.string().max(MAX_FILE_BYTES), summary: z.string().max(200).optional() }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const existing = await getStore().getOne<Record<string, unknown>>("project_files", { project_id: ctx.project.id, path });
        const saved = await applyWrite(ctx, path, String(input.content), existing ? "update_file" : "create_file", typeof input.summary === "string" && input.summary ? input.summary : `Wrote ${path}`);
        return { summary: `${existing ? "Updated" : "Created"} ${path} (${saved.bytes} bytes, v${saved.version}).`, data: { path, version: saved.version, created: !existing }, changedPaths: [path] };
      },
    },
    {
      id: "workspace_apply_patch",
      name: "Apply workspace patch",
      description: "Apply a focused exact-once patch to an authorized workspace file.",
      category: "filesystem",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 15_000,
      inputSchema: z.object({ path: z.string().min(1).max(240), search: z.string().min(1).max(20_000), replace: z.string().max(20_000), summary: z.string().max(200).optional() }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const file = (await projectFileMap(ctx)).get(path);
        if (!file) throw new AppError("NOT_FOUND", `File ${path} does not exist.`, 404);
        const search = String(input.search);
        const replace = String(input.replace);
        const occurrences = file.content.split(search).length - 1;
        if (occurrences === 0) throw new AppError("VALIDATION_ERROR", `Patch target was not found in ${path}.`, 400, { code: "PATCH_SEARCH_NOT_FOUND" });
        if (occurrences > 1) throw new AppError("VALIDATION_ERROR", `Patch target appears ${occurrences} times in ${path}; use a unique search snippet.`, 400, { code: "PATCH_SEARCH_AMBIGUOUS" });
        const next = file.content.replace(search, replace);
        const saved = await applyWrite(ctx, path, next, "update_file", typeof input.summary === "string" && input.summary ? input.summary : `Patched ${path}`);
        const diff = buildDiff(file.content, next, 120);
        return { summary: `Patched ${path} (${diff.additions} addition(s), ${diff.deletions} deletion(s), v${saved.version}).`, data: { path, version: saved.version, ...diff }, changedPaths: [path] };
      },
    },
    {
      id: "workspace_replace_in_file",
      name: "Replace in workspace file",
      description: "Replace an exact-once or all literal occurrences in an authorized workspace file.",
      category: "filesystem",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 15_000,
      inputSchema: z.object({ path: z.string().min(1).max(240), search: z.string().min(1).max(20_000), replace: z.string().max(20_000), all: z.boolean().optional() }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const file = (await projectFileMap(ctx)).get(path);
        if (!file) throw new AppError("NOT_FOUND", `File ${path} does not exist.`, 404);
        const search = String(input.search);
        const replace = String(input.replace);
        const occurrences = file.content.split(search).length - 1;
        if (occurrences === 0) throw new AppError("VALIDATION_ERROR", `Search text was not found in ${path}.`, 400);
        if (!input.all && occurrences > 1) throw new AppError("VALIDATION_ERROR", `Search text appears ${occurrences} times; use workspace_apply_patch with more context or all=true.`, 400);
        const next = input.all ? file.content.split(search).join(replace) : file.content.replace(search, replace);
        const saved = await applyWrite(ctx, path, next, "update_file", `Replaced text in ${path}`);
        return { summary: `Replaced ${input.all ? occurrences : 1} occurrence(s) in ${path} (v${saved.version}).`, data: { path, replacements: input.all ? occurrences : 1, version: saved.version }, changedPaths: [path] };
      },
    },
    {
      id: "workspace_create_directory",
      name: "Create workspace directory",
      description: "Create a persistent directory entry in the workspace.",
      category: "filesystem",
      risk: "write",
      readOnly: false,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ path: z.string().min(1).max(240) }),
      async execute(input, ctx) {
        const path = safePath(input.path).replace(/\/+$/, "");
        const store = getStore();
        const rows = await store.list<Record<string, unknown>>("project_folders", { org_id: ctx.auth.orgId }, { limit: 300 });
        const existing = rows.find((row) => {
          const metadata = row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
          return metadata.projectId === ctx.project.id && metadata.path === path;
        });
        if (!existing) {
          await store.insertRow("project_folders", {
            org_id: ctx.auth.orgId,
            user_id: ctx.auth.userId,
            name: path.split("/").pop() ?? path,
            parent_id: null,
            metadata: { projectId: ctx.project.id, path, kind: "directory" },
          });
        }
        return { summary: `Directory ${path} ready.`, data: { path, created: !existing }, changedPaths: [] };
      },
    },
    {
      id: "workspace_rename_file",
      name: "Rename workspace file",
      description: "Rename a file inside the workspace while preserving content.",
      category: "filesystem",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 15_000,
      inputSchema: z.object({ from: z.string().min(1).max(240), to: z.string().min(1).max(240) }),
      async execute(input, ctx) {
        const from = safePath(input.from);
        const to = safePath(input.to);
        return moveWorkspaceFile(ctx, from, to);
      },
    },
    {
      id: "workspace_move_file",
      name: "Move workspace file",
      description: "Move a file to another path inside the workspace.",
      category: "filesystem",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 15_000,
      inputSchema: z.object({ from: z.string().min(1).max(240), to: z.string().min(1).max(240), overwrite: z.boolean().optional() }),
      async execute(input, ctx) {
        const from = safePath(input.from);
        const to = safePath(input.to);
        return moveWorkspaceFile(ctx, from, to, input.overwrite === true);
      },
    },
    {
      id: "workspace_delete_file",
      name: "Delete workspace file",
      description: "Delete an authorized workspace file (entry pages are protected).",
      category: "filesystem",
      risk: "destructive",
      readOnly: false,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ path: z.string().min(1).max(240) }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        if (path === "index.html") throw new AppError("VALIDATION_ERROR", "index.html is the entry page and cannot be deleted.", 400);
        const files = await projectFileMap(ctx);
        if (!files.has(path)) throw new AppError("NOT_FOUND", `File ${path} does not exist.`, 404);
        await getStore().applyFileOperations({
          orgId: ctx.auth.orgId,
          projectId: ctx.project.id,
          userId: ctx.auth.userId,
          promptMessageId: null,
          createdByAi: true,
          operations: [{ op: "delete_file", path, summary: `Deleted ${path}` }],
        });
        return { summary: `Deleted ${path}.`, data: { path, deleted: true }, changedPaths: [path] };
      },
    },
    {
      id: "workspace_compare_files",
      name: "Compare workspace files",
      description: "Compare two workspace files and return a redacted diff summary.",
      category: "filesystem",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ left: z.string().min(1).max(240), right: z.string().min(1).max(240) }),
      async execute(input, ctx) {
        const left = safePath(input.left);
        const right = safePath(input.right);
        const files = await projectFileMap(ctx);
        const a = files.get(left);
        const b = files.get(right);
        if (!a) throw new AppError("NOT_FOUND", `File ${left} does not exist.`, 404);
        if (!b) throw new AppError("NOT_FOUND", `File ${right} does not exist.`, 404);
        const diff = buildDiff(a.content, b.content);
        return { summary: `Compared ${left} and ${right}: ${diff.additions} addition(s), ${diff.deletions} deletion(s).`, data: { left, right, identical: a.content === b.content, ...diff } };
      },
    },
    {
      id: "workspace_get_file_diff",
      name: "Get workspace file diff",
      description: "Show diff between the current file and a previous version or checkpoint baseline.",
      category: "versioning",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ path: z.string().min(1).max(240), versionId: z.string().max(160).optional() }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const store = getStore();
        const files = await projectFileMap(ctx);
        const current = files.get(path);
        if (!current) throw new AppError("NOT_FOUND", `File ${path} does not exist.`, 404);
        const versions = await store.listFileVersions(ctx.project.id, path);
        let previous: Record<string, unknown> | undefined;
        if (typeof input.versionId === "string" && input.versionId) {
          previous = versions.find((version) => String(version.id) === input.versionId) as unknown as Record<string, unknown> | undefined;
          if (!previous) throw new AppError("NOT_FOUND", "Requested file version was not found.", 404);
        } else {
          previous = versions.find((version) => version.content !== current.content) as unknown as Record<string, unknown> | undefined;
        }
        if (!previous) return { summary: `No earlier version differs from current ${path}.`, data: { path, identical: true, diff: "" } };
        const diff = buildDiff(String(previous.content ?? ""), current.content);
        return { summary: `Diff for ${path} against version ${String(previous.version ?? "?")}.`, data: { path, againstVersion: previous.version ?? null, againstCreatedAt: previous.created_at ?? null, ...diff } };
      },
    },
    {
      id: "workspace_get_changed_files",
      name: "Get changed workspace files",
      description: "List files changed by AI edits or runtime commands compared to the template baseline.",
      category: "versioning",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const store = getStore();
        const changed = new Set<string>();
        const workspace = await store.getOne<Record<string, unknown>>("editor_workspaces", { project_id: ctx.project.id, org_id: ctx.auth.orgId });
        if (workspace && typeof workspace.template_version_id === "string" && workspace.template_version_id) {
          const version = await store.getOne<Record<string, unknown>>("template_versions", { id: workspace.template_version_id });
          const snapshot = version?.snapshot && typeof version.snapshot === "object" ? (version.snapshot as Record<string, unknown>) : null;
          const snapshotFiles = Array.isArray(snapshot?.files) ? (snapshot.files as Array<Record<string, unknown>>) : [];
          const baseline = new Map(snapshotFiles.map((file) => [String(file.path), String(file.sha256 ?? "")]));
          for (const file of (await projectFileMap(ctx)).values()) {
            const expected = baseline.get(file.path);
            if (!expected || expected !== sha256(file.content)) changed.add(file.path);
          }
        } else {
          const versions = await store.list<Record<string, unknown>>("project_file_versions", { project_id: ctx.project.id }, { limit: 1000 });
          for (const version of versions) if (version.created_by_ai === true && typeof version.path === "string") changed.add(version.path);
        }
        return { summary: `${changed.size} changed file(s).`, data: { files: Array.from(changed).sort() } };
      },
    },
    {
      id: "workspace_file_outline",
      name: "Get file outline",
      description: "Return symbols and structural outline for a workspace file.",
      category: "code_intelligence",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ path: z.string().min(1).max(240) }),
      async execute(input, ctx) {
        const path = safePath(input.path);
        const files = Array.from((await projectFileMap(ctx)).values()).map((file) => ({ path: file.path, content: file.content }));
        const outline = fileOutline(files, path);
        return { summary: `Outlined ${path} (${outline.lineCount} lines).`, data: { ...outline } };
      },
    },
  ];
}

async function moveWorkspaceFile(ctx: HarnessToolContext, from: string, to: string, overwrite = false): Promise<{ summary: string; data?: Record<string, unknown>; changedPaths?: string[] }> {
  if (from === to) return { summary: `File ${from} is already at that path.`, data: { from, to, changed: false }, changedPaths: [] };
  if (from === "index.html") throw new AppError("VALIDATION_ERROR", "index.html is the entry page and cannot be moved.", 400);
  const store = getStore();
  const files = await projectFileMap(ctx);
  const source = files.get(from);
  if (!source) throw new AppError("NOT_FOUND", `File ${from} does not exist.`, 404);
  const target = files.get(to);
  if (target && !overwrite) throw new AppError("CONFLICT", `Target file ${to} already exists.`, 409);
  if (source.content.length > MAX_FILE_BYTES) throw new AppError("VALIDATION_ERROR", "File is too large to move.", 413);
  const operations: Array<
    | { op: "create_file"; path: string; content: string; summary: string }
    | { op: "update_file"; path: string; content: string; summary: string }
    | { op: "delete_file"; path: string; summary: string }
  > = [{ op: target ? "update_file" : "create_file", path: to, content: source.content, summary: `Moved from ${from} to ${to}` }, { op: "delete_file", path: from, summary: `Moved ${from} to ${to}` }];
  await store.applyFileOperations({
    orgId: ctx.auth.orgId,
    projectId: ctx.project.id,
    userId: ctx.auth.userId,
    promptMessageId: null,
    createdByAi: true,
    operations,
  });
  return { summary: `Moved ${from} to ${to}.`, data: { from, to, moved: true, overwritten: Boolean(target) }, changedPaths: [from, to] };
}
