import { createHash } from "node:crypto";
import { getStore, nowIso } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import type { AuthContext } from "@getlayers/shared";
import {
  buildProjectCodeIndex,
  extractPromptKeywords,
  isIgnoredPath,
  sha256,
  type DependencyNode,
  type ProjectCodeIndexRecord,
  type ProjectFile,
} from "@getlayers/studio-code-intel";
import { requireEditorProject } from "./access";

export interface ProjectKnowledge {
  schemaVersion: 1;
  projectId: string;
  generatedAt: string;
  contentHash: string;
  repository: {
    fileCount: number;
    totalBytes: number;
    languages: Record<string, number>;
    entryPoints: string[];
    configFiles: string[];
    projectType: string;
  };
  frameworks: {
    detected: string[];
    frontend: string | null;
    backend: string | null;
    testing: string[];
    auth: string[];
    database: string[];
  };
  packageManifest: {
    name: string | null;
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
  } | null;
  routes: Array<{ path: string; file: string; kind: string }>;
  components: string[];
  layouts: string[];
  stylesheets: string[];
  designTokens: Record<string, string>;
  database: {
    models: string[];
    migrations: string[];
    envRequirements: string[];
  };
  auth: { files: string[] };
  backend: { files: string[] };
  tests: { files: string[] };
  symbols: ProjectCodeIndexRecord["symbols"];
  ast: Record<string, { parsed: boolean; syntaxErrors: number; imports: number; exports: number; components: string[]; hooks: string[]; lineCount: number }>;
  dependencyGraph: Record<string, DependencyNode>;
  fileHashes: Record<string, string>;
  incremental: {
    changedFiles: string[];
    addedFiles: string[];
    removedFiles: string[];
    unchangedFiles: number;
  };
}

export interface KnowledgeView {
  id: string;
  version: number;
  contentHash: string;
  generatedAt: string;
  stale: boolean;
  changedSinceIndex: boolean;
  knowledge: ProjectKnowledge;
}

function hashFiles(files: ProjectFile[]): string {
  const entries = files
    .filter((file) => !isSensitivePath(file.path) && !isIgnoredPath(file.path))
    .map((file) => `${file.path.replace(/\\/g, "/")}:${sha256(file.content)}`)
    .sort();
  return createHash("sha256").update(entries.join("\n")).digest("hex");
}

function parsePackageManifest(files: ProjectFile[]): ProjectKnowledge["packageManifest"] {
  const pkg = files.find((file) => file.path === "package.json");
  if (!pkg) return null;
  try {
    const parsed = JSON.parse(pkg.content) as Record<string, unknown>;
    const asStringRecord = (value: unknown): Record<string, string> => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return {};
      const out: Record<string, string> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (typeof entry === "string") out[key] = entry.slice(0, 80);
      }
      return out;
    };
    return {
      name: typeof parsed.name === "string" ? parsed.name.slice(0, 200) : null,
      scripts: asStringRecord(parsed.scripts),
      dependencies: { ...asStringRecord(parsed.devDependencies), ...asStringRecord(parsed.dependencies) },
    };
  } catch {
    return null;
  }
}

export function buildProjectKnowledge(files: ProjectFile[], projectId: string, previousHashes: Record<string, string> = {}, generatedAt = nowIso()): ProjectKnowledge {
  const safeFiles = files.filter((file) => !isSensitivePath(file.path));
  const index = buildProjectCodeIndex(safeFiles, { projectId, generatedAt });
  const deps = Object.keys(parsePackageManifest(safeFiles)?.dependencies ?? {});
  const detected = new Set<string>();
  const frontend = deps.includes("next") ? "Next.js" : deps.includes("vite") ? "Vite" : deps.includes("react") ? "React" : deps.includes("vue") ? "Vue" : deps.includes("svelte") ? "Svelte" : index.projectType === "static-html" || index.projectType === "prebuilt-static" ? "Static HTML" : null;
  const backend = deps.includes("next") ? "Next.js API routes" : deps.includes("express") ? "Express" : deps.includes("fastify") ? "Fastify" : deps.includes("hono") ? "Hono" : index.backendFiles.length > 0 ? "Node.js handlers" : null;
  const testing = deps.filter((name) => /^(vitest|jest|@playwright\/test|mocha|ava|tap)$/.test(name));
  const authDeps = deps.filter((name) => /clerk|next-auth|passport|auth0|supabase|better-auth|lucia/.test(name));
  const dbDeps = deps.filter((name) => /prisma|drizzle|mongoose|pg|mysql2|better-sqlite3|supabase|kysely/.test(name));
  for (const value of [frontend, backend, ...testing, ...authDeps, ...dbDeps]) if (value) detected.add(value);
  for (const model of index.databaseModels) detected.add(`model:${model}`);
  const currentHashes = index.fileHashes;
  const changedFiles: string[] = [];
  const addedFiles: string[] = [];
  let unchangedFiles = 0;
  for (const [path, hash] of Object.entries(currentHashes)) {
    const previous = previousHashes[path];
    if (!previous) addedFiles.push(path);
    else if (previous !== hash) changedFiles.push(path);
    else unchangedFiles += 1;
  }
  const removedFiles = Object.keys(previousHashes).filter((path) => !(path in currentHashes));
  const ast: ProjectKnowledge["ast"] = {};
  for (const [path, analysis] of Object.entries(index.ast)) {
    ast[path] = {
      parsed: analysis.parsed,
      syntaxErrors: analysis.syntaxErrors,
      imports: analysis.imports.length,
      exports: analysis.exports.length,
      components: analysis.components,
      hooks: analysis.hooks,
      lineCount: analysis.lineCount,
    };
  }
  const database: ProjectKnowledge["database"] = {
    models: index.databaseModels,
    migrations: index.migrations,
    envRequirements: [...index.envRequirements],
  };
  // Env templates (.env.example/.env.sample) are excluded from source indexing,
  // but their variable names are useful setup knowledge (values are never read).
  const envNames = new Set(database.envRequirements);
  for (const file of files) {
    const normalized = file.path.replace(/\\/g, "/");
    if (!isSensitivePath(normalized)) continue;
    if (!/(^|\/)\.env\.(example|sample|template)$/i.test(normalized)) continue;
    for (const line of file.content.split(/\r?\n/)) {
      const name = /^\s*([A-Z][A-Z0-9_]{1,80})\s*=/.exec(line)?.[1];
      if (name) envNames.add(name);
    }
  }
  database.envRequirements = Array.from(envNames).sort();
  return {
    schemaVersion: 1,
    projectId,
    generatedAt,
    contentHash: hashFiles(safeFiles),
    repository: {
      fileCount: index.totalFiles,
      totalBytes: index.totalBytes,
      languages: index.languages,
      entryPoints: index.entryPoints,
      configFiles: index.configFiles,
      projectType: index.projectType,
    },
    frameworks: {
      detected: Array.from(detected).sort(),
      frontend,
      backend,
      testing,
      auth: authDeps.length > 0 ? authDeps : index.authFiles.length > 0 ? ["custom auth files"] : [],
      database: dbDeps,
    },
    packageManifest: parsePackageManifest(safeFiles),
    routes: index.routes,
    components: index.components,
    layouts: index.layouts,
    stylesheets: index.stylesheets,
    designTokens: index.designTokens,
    database,
    auth: { files: index.authFiles },
    backend: { files: index.backendFiles },
    tests: { files: index.testFiles },
    symbols: index.symbols,
    ast,
    dependencyGraph: index.dependencyGraph,
    fileHashes: currentHashes,
    incremental: { changedFiles, addedFiles, removedFiles, unchangedFiles },
  };
}

async function latestKnowledgeRow(projectId: string): Promise<Record<string, unknown> | null> {
  const rows = await getStore().list<Record<string, unknown>>("editor_project_knowledge", { project_id: projectId }, { orderBy: "version", ascending: false, limit: 1 });
  return rows[0] ?? null;
}

function rowToView(row: Record<string, unknown>, currentHash: string | null): KnowledgeView | null {
  const knowledge = row.knowledge as ProjectKnowledge | undefined;
  if (!knowledge || typeof knowledge !== "object") return null;
  return {
    id: String(row.id),
    version: Number(row.version ?? 1),
    contentHash: String(row.content_hash ?? knowledge.contentHash ?? ""),
    generatedAt: String(knowledge.generatedAt ?? row.updated_at ?? row.created_at ?? ""),
    stale: currentHash !== null && String(row.content_hash ?? "") !== currentHash,
    changedSinceIndex: currentHash !== null && String(row.content_hash ?? "") !== currentHash,
    knowledge,
  };
}

export async function refreshProjectKnowledge(input: { auth: AuthContext; projectId: string }): Promise<KnowledgeView> {
  const started = Date.now();
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const store = getStore();
  const rawFiles = (await store.getProjectFiles(project.id)).map((file) => ({ path: file.path, content: file.content }));
  const previous = await latestKnowledgeRow(project.id);
  const previousHashesRaw = previous?.knowledge && typeof previous.knowledge === "object" ? (previous.knowledge as Record<string, unknown>).fileHashes : {};
  const previousHashes: Record<string, string> = {};
  if (previousHashesRaw && typeof previousHashesRaw === "object" && !Array.isArray(previousHashesRaw)) {
    for (const [path, hash] of Object.entries(previousHashesRaw as Record<string, unknown>)) if (typeof hash === "string") previousHashes[path] = hash;
  }
  const currentHash = hashFiles(rawFiles);
  if (previous && String(previous.content_hash ?? "") === currentHash) {
    const view = rowToView(previous, currentHash);
    if (view) {
      await store.insertRow("editor_performance_metrics", {
        org_id: input.auth.orgId,
        project_id: project.id,
        metric_key: "knowledge.refresh",
        metric_value: Date.now() - started,
        unit: "ms",
        metadata: { unchanged: true, version: view.version },
      });
      return view;
    }
  }
  const knowledge = buildProjectKnowledge(rawFiles, project.id, previousHashes);
  const version = Number(previous?.version ?? 0) + 1;
  const inserted = await store.insertRow("editor_project_knowledge", {
    org_id: project.org_id,
    project_id: project.id,
    version,
    knowledge,
    content_hash: knowledge.contentHash,
    updated_by: input.auth.userId,
    updated_at: nowIso(),
  });
  // Retain a bounded history of knowledge snapshots.
  const snapshots = await store.list<Record<string, unknown>>("editor_project_knowledge", { project_id: project.id }, { orderBy: "version", ascending: false, limit: 30 });
  for (const stale of snapshots.slice(20)) {
    await store.deleteRows("editor_project_knowledge", { id: stale.id }).catch(() => 0);
  }
  await store.insertRow("editor_performance_metrics", {
    org_id: input.auth.orgId,
    project_id: project.id,
    metric_key: "knowledge.refresh",
    metric_value: Date.now() - started,
    unit: "ms",
    metadata: {
      unchanged: false,
      version,
      changedFiles: knowledge.incremental.changedFiles.length,
      addedFiles: knowledge.incremental.addedFiles.length,
      removedFiles: knowledge.incremental.removedFiles.length,
    },
  });
  const view = rowToView(inserted, currentHash);
  if (!view) throw new Error("Knowledge persistence failed.");
  return view;
}

export async function getProjectKnowledge(auth: AuthContext, projectId: string): Promise<KnowledgeView | null> {
  const { project } = await requireEditorProject(auth, projectId);
  const row = await latestKnowledgeRow(project.id);
  if (!row) return null;
  const files = (await getStore().getProjectFiles(project.id)).filter((file) => !isSensitivePath(file.path)).map((file) => ({ path: file.path, content: file.content }));
  return rowToView(row, hashFiles(files));
}

export interface KnowledgeSearchHit {
  path: string;
  kind: "file" | "symbol" | "route" | "component" | "dependency" | "model" | "test";
  label: string;
  detail?: string;
}

export async function searchProjectKnowledge(auth: AuthContext, projectId: string, queryInput: string): Promise<{ query: string; terms: string[]; hits: KnowledgeSearchHit[]; truncated: boolean }> {
  const query = queryInput.trim().slice(0, 120);
  if (!query) return { query: "", terms: [], hits: [], truncated: false };
  const { project } = await requireEditorProject(auth, projectId);
  let view = await getProjectKnowledge(auth, project.id);
  if (!view || view.stale) view = await refreshProjectKnowledge({ auth, projectId: project.id });
  const terms = extractPromptKeywords(query).map((term) => term.toLowerCase());
  const needles = [query.toLowerCase(), ...terms].filter(Boolean);
  const hits: KnowledgeSearchHit[] = [];
  const seen = new Set<string>();
  const push = (hit: KnowledgeSearchHit) => {
    const key = `${hit.kind}:${hit.path}:${hit.label}`;
    if (seen.has(key) || hits.length >= 80) return;
    seen.add(key);
    hits.push(hit);
  };
  const matches = (value: string) => needles.some((needle) => value.toLowerCase().includes(needle));
  const knowledge = view.knowledge;
  for (const path of Object.keys(knowledge.fileHashes)) {
    if (matches(path)) push({ path, kind: "file", label: path });
  }
  for (const route of knowledge.routes) {
    if (matches(route.path) || matches(route.file)) push({ path: route.file, kind: "route", label: route.path, detail: route.kind });
  }
  for (const component of knowledge.components) {
    if (matches(component)) push({ path: "components", kind: "component", label: component });
  }
  for (const [path, fileSymbols] of Object.entries(knowledge.symbols)) {
    for (const [symbolKind, values] of Object.entries(fileSymbols)) {
      if (!Array.isArray(values)) continue;
      for (const value of values) {
        if (typeof value === "string" && matches(value)) push({ path, kind: "symbol", label: value, detail: symbolKind });
      }
    }
  }
  for (const model of knowledge.database.models) {
    if (matches(model)) push({ path: "database", kind: "model", label: model });
  }
  for (const dependency of Object.keys(knowledge.packageManifest?.dependencies ?? {})) {
    if (matches(dependency)) push({ path: "package.json", kind: "dependency", label: dependency });
  }
  for (const testFile of knowledge.tests.files) {
    if (matches(testFile)) push({ path: testFile, kind: "test", label: testFile });
  }
  return { query, terms, hits, truncated: hits.length >= 80 };
}
