import { detectLanguages } from "./language-detection";
import { buildRepoMap, type FileSymbols } from "./repo-map";
import { isIgnoredPath, isSensitivePath, sha256, sourceVsCompiledSummary, type ProjectFile } from "./source-vs-compiled";
import { extractMarkupStructure, isJavaScriptTypeScriptPath, parseTypeScriptFile, type AstAnalysis } from "./ast-parser";

export interface DependencyNode {
  imports: string[];
  importedBy: string[];
  unresolved: string[];
}

export interface ProjectCodeIndexRecord {
  projectId: string;
  indexVersion: number;
  generatedAt: string;
  totalFiles: number;
  totalBytes: number;
  languages: Record<string, number>;
  entryPoints: string[];
  routes: Array<{ path: string; file: string; kind: "page" | "api" | "html" }>;
  assets: string[];
  symbols: Record<string, FileSymbols>;
  fileHashes: Record<string, string>;
  repoMap: string;
  projectType: string;
  sourceFiles: string[];
  compiledFiles: string[];
  ast: Record<string, AstAnalysis>;
  dependencyGraph: Record<string, DependencyNode>;
  components: string[];
  layouts: string[];
  stylesheets: string[];
  designTokens: Record<string, string>;
  databaseModels: string[];
  migrations: string[];
  testFiles: string[];
  envRequirements: string[];
  configFiles: string[];
  authFiles: string[];
  backendFiles: string[];
}

export interface BuildIndexOptions {
  projectId: string;
  indexVersion?: number;
  generatedAt?: string;
}

function resolveImportPath(fromPath: string, specifier: string, filePaths: Set<string>): string | null {
  if (!specifier.startsWith(".") && !specifier.startsWith("@/") && !specifier.startsWith("~/")) return null;
  const baseDir = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
  const raw = specifier.startsWith("@/") || specifier.startsWith("~/")
    ? specifier.slice(2)
    : [...baseDir.split("/").filter(Boolean), ...specifier.split("/")];
  const stack: string[] = [];
  for (const part of raw) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  const joined = stack.join("/");
  const candidates = [joined, `${joined}.ts`, `${joined}.tsx`, `${joined}.js`, `${joined}.jsx`, `${joined}/index.ts`, `${joined}/index.tsx`, `${joined}/index.js`, `${joined}/index.jsx`];
  for (const candidate of candidates) if (filePaths.has(candidate)) return candidate;
  return null;
}

export function buildProjectCodeIndex(files: ProjectFile[], options: BuildIndexOptions): ProjectCodeIndexRecord {
  const indexed = files.filter((f) => !isIgnoredPath(f.path) && !isSensitivePath(f.path));
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const langSummary = detectLanguages(indexed);
  const repo = buildRepoMap({ files: indexed, generatedAt, ...(options.indexVersion !== undefined ? { indexVersion: options.indexVersion } : {}) });
  const source = sourceVsCompiledSummary(indexed);
  const totalBytes = indexed.reduce((sum, file) => sum + file.content.length, 0);
  const filePaths = new Set(indexed.map((file) => file.path));
  const ast: Record<string, AstAnalysis> = {};
  const dependencyGraph: Record<string, DependencyNode> = {};
  const components = new Set<string>();
  const layouts = new Set<string>();
  const stylesheets: string[] = [];
  const designTokens: Record<string, string> = {};
  const databaseModels = new Set<string>();
  const migrations: string[] = [];
  const testFiles: string[] = [];
  const envRequirements = new Set<string>();
  const configFiles: string[] = [];
  const authFiles: string[] = [];
  const backendFiles: string[] = [];
  for (const file of indexed) {
    const path = file.path.replace(/\\/g, "/");
    const lower = path.toLowerCase();
    if (isJavaScriptTypeScriptPath(path)) {
      const analysis = parseTypeScriptFile(path, file.content);
      ast[path] = analysis;
      const resolved: string[] = [];
      const unresolved: string[] = [];
      for (const imported of analysis.imports) {
        const target = resolveImportPath(path, imported.source, filePaths);
        if (target) resolved.push(target);
        else if (imported.source.startsWith(".") || imported.source.startsWith("@/") || imported.source.startsWith("~/")) unresolved.push(imported.source);
      }
      dependencyGraph[path] = { imports: Array.from(new Set(resolved)), importedBy: [], unresolved };
      if (/^app\/layout\.(tsx?|jsx?)$/i.test(path) || /^pages\/_app\.(tsx?|jsx?)$/i.test(path)) layouts.add(path);
      if (analysis.components.length > 0) for (const component of analysis.components) components.add(component);
      if (/auth|login|signin|signup|register|session/i.test(path)) authFiles.push(path);
      if (/\/api\/|^api\/|^app\/api\/|^pages\/api\/|(^|\/)(server|middleware)\.(tsx?|jsx?|mjs|cjs)$/i.test(path)) backendFiles.push(path);
    }
    const structure = extractMarkupStructure(path, file.content);
    for (const [key, value] of Object.entries(structure.cssVariables)) if (!(key in designTokens)) designTokens[key] = value;
    if (lower.endsWith(".css") || lower.endsWith(".scss")) stylesheets.push(path);
    if (/prisma\/schema\.prisma$/i.test(path)) {
      for (const match of file.content.matchAll(/\bmodel\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g)) databaseModels.add(match[1]!);
    }
    if (/\.sql$/i.test(path) || /migrations?\//i.test(path)) {
      migrations.push(path);
      for (const match of file.content.matchAll(/\bcreate\s+table(?:\s+if\s+not\s+exists)?\s+["`]?(?:[a-zA-Z0-9_]+\.)?["`]?([a-zA-Z0-9_]+)["`]?/gi)) databaseModels.add(match[1]!);
    }
    if (/(^|\/)(__tests__\/|tests?\/)|\.(test|spec)\.(tsx?|jsx?|mjs|cjs)$/i.test(path)) testFiles.push(path);
    if (/(^|\/)(\.env\.example|\.env\.sample|README\.md|package\.json|next\.config\.|vite\.config\.|tsconfig\.json|docker-compose\.ya?ml|Dockerfile|prisma\/schema\.prisma|manifest\.json|site\.json)$/i.test(path) || /(^|\/)(public|assets)\//i.test(path)) configFiles.push(path);
    if (path === ".env.example" || path === ".env.sample") {
      for (const line of file.content.split(/\r?\n/)) {
        const name = /^([A-Z][A-Z0-9_]{1,80})=/.exec(line)?.[1];
        if (name) envRequirements.add(name);
      }
    }
  }
  for (const [from, node] of Object.entries(dependencyGraph)) {
    for (const target of node.imports) {
      const targetNode = dependencyGraph[target];
      if (targetNode && !targetNode.importedBy.includes(from)) targetNode.importedBy.push(from);
      if (targetNode) targetNode.importedBy.sort();
    }
  }
  return {
    projectId: options.projectId,
    indexVersion: options.indexVersion ?? 1,
    generatedAt,
    totalFiles: indexed.length,
    totalBytes,
    languages: langSummary.languages,
    entryPoints: langSummary.entryPoints,
    routes: langSummary.routes,
    assets: langSummary.assets,
    symbols: repo.symbols,
    fileHashes: repo.fileHashes,
    repoMap: repo.repoMap,
    projectType: repo.projectType ?? source.projectType,
    sourceFiles: source.sourceFiles,
    compiledFiles: source.compiledFiles,
    ast,
    dependencyGraph,
    components: Array.from(components).sort(),
    layouts: Array.from(layouts).sort(),
    stylesheets: Array.from(new Set(stylesheets)).sort(),
    designTokens,
    databaseModels: Array.from(databaseModels).sort(),
    migrations: Array.from(new Set(migrations)).sort(),
    testFiles: Array.from(new Set(testFiles)).sort(),
    envRequirements: Array.from(envRequirements).sort(),
    configFiles: Array.from(new Set(configFiles)).sort(),
    authFiles: Array.from(new Set(authFiles)).sort(),
    backendFiles: Array.from(new Set(backendFiles)).sort(),
  };
}

export function fileHashRows(files: ProjectFile[]): Array<{ path: string; sha256: string; bytes: number }> {
  return files
    .filter((f) => !isIgnoredPath(f.path) && !isSensitivePath(f.path))
    .map((file) => ({ path: file.path, sha256: sha256(file.content), bytes: file.content.length }));
}
