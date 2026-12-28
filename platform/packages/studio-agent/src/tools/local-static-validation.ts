import { validateHtmlDocument, validateProjectPath } from "@getlayers/shared";
import { isSensitivePath, type ProjectFile } from "@getlayers/studio-code-intel";

export interface StaticBuildResult {
  ok: boolean;
  log: string;
  issues: string[];
  durationMs: number;
}

const MAX_HTML_BYTES = 1_500_000;

function validHtmlFile(file: ProjectFile): string[] {
  return validateHtmlDocument(file.path, file.content, MAX_HTML_BYTES);
}

/**
 * Deterministic local build/validation for static templates and framework
 * manifests. No generated code is executed in the control plane.
 */
export function validateStaticArtifact(files: Array<{ path: string; content: string }>): StaticBuildResult {
  const started = Date.now();
  const issues: string[] = [];
  const log: string[] = [];
  // Secret files are excluded from validation/build inputs entirely.
  files = files.filter((file) => !isSensitivePath(file.path));
  if (files.length === 0) issues.push("Project has no files.");
  if (files.length > 100) issues.push(`Project has ${files.length} files; the limit is 100.`);
  const seen = new Set<string>();
  for (const file of files) {
    try {
      const clean = validateProjectPath(file.path);
      if (seen.has(clean)) issues.push(`Duplicate path: ${clean}`);
      seen.add(clean);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : "Invalid file path.");
    }
  }
  const pkgFile = files.find((f) => f.path === "package.json");
  const htmlFiles = files.filter((f) => /\.html?$/i.test(f.path));
  if (pkgFile) {
    try {
      const parsed = JSON.parse(pkgFile.content) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") issues.push("package.json must be a JSON object.");
      log.push(`[build] package.json parsed A� ${Object.keys(parsed).length} top-level keys`);
    } catch {
      issues.push("package.json is not valid JSON.");
    }
  }
  const index = files.find((f) => f.path === "index.html");
  if (index) {
    issues.push(...validHtmlFile(index));
    log.push(`[build] entry index.html A� ${(index.content.length / 1024).toFixed(1)} KB A� ${files.length} file(s)`);
  } else if (!pkgFile) {
    issues.push("Missing index.html entry page.");
  }
  for (const html of htmlFiles) {
    if (html.path !== "index.html") issues.push(...validHtmlFile(html));
  }
  const site = files.find((f) => f.path === "site.json");
  if (site) {
    try {
      JSON.parse(site.content);
      log.push("[build] site.json valid JSON");
    } catch {
      issues.push("site.json is not valid JSON.");
    }
  }
  const compiled = files.filter((f) => /^assets\/js\/.*\.m?js$/i.test(f.path));
  if (compiled.length > 0) log.push(`[build] prebuilt static bundle A� ${compiled.length} chunk(s) verified as text`);
  for (const file of files) {
    if (/^app\/api\/.*\/route\.tsx?$/.test(file.path)) {
      if (!/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)/.test(file.content)) {
        issues.push(`${file.path} must export an HTTP method handler.`);
      } else {
        log.push(`[build] API route handler found: ${file.path}`);
      }
    }
  }
  const ok = issues.length === 0;
  log.push(ok ? `[build] verification passed in ${Date.now() - started} ms` : `[build] verification failed with ${issues.length} issue(s)`);
  return { ok, log: log.join("\n"), issues, durationMs: Date.now() - started };
}

export function canProjectSupportBackendFiles(files: ProjectFile[]): boolean {
  const hasPkg = files.some((f) => f.path === "package.json");
  const htmlOnly = files.some((f) => f.path === "index.html") && !hasPkg;
  if (htmlOnly && !files.some((f) => f.path.startsWith("app/") || f.path.startsWith("pages/") || f.path.startsWith("src/") || f.path === "server.js" || f.path === "server.ts")) {
    return false;
  }
  return hasPkg || files.some((f) => f.path.startsWith("app/") || f.path.startsWith("pages/") || f.path.startsWith("src/") || f.path === "server.js" || f.path === "server.ts");
}
