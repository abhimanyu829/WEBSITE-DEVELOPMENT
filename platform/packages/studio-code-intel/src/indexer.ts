import { detectLanguages } from "./language-detection";
import { buildRepoMap, type FileSymbols } from "./repo-map";
import { isIgnoredPath, isSensitivePath, sha256, sourceVsCompiledSummary, type ProjectFile } from "./source-vs-compiled";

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
}

export interface BuildIndexOptions {
  projectId: string;
  indexVersion?: number;
  generatedAt?: string;
}

export function buildProjectCodeIndex(files: ProjectFile[], options: BuildIndexOptions): ProjectCodeIndexRecord {
  const indexed = files.filter((f) => !isIgnoredPath(f.path) && !isSensitivePath(f.path));
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const langSummary = detectLanguages(indexed);
  const repo = buildRepoMap({ files: indexed, generatedAt, ...(options.indexVersion !== undefined ? { indexVersion: options.indexVersion } : {}) });
  const source = sourceVsCompiledSummary(indexed);
  const totalBytes = indexed.reduce((sum, file) => sum + file.content.length, 0);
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
  };
}

export function fileHashRows(files: ProjectFile[]): Array<{ path: string; sha256: string; bytes: number }> {
  return files
    .filter((f) => !isIgnoredPath(f.path) && !isSensitivePath(f.path))
    .map((file) => ({ path: file.path, sha256: sha256(file.content), bytes: file.content.length }));
}
