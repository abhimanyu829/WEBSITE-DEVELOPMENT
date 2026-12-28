import { createHash } from "node:crypto";
import { isSensitivePath } from "@getlayers/context-security";

export { isSensitivePath };

export interface ProjectFile {
  path: string;
  content: string;
}

export const IGNORED_INDEX_PATHS = ["node_modules/", ".git/", ".next/", ".turbo/", ".data/", "coverage/"];

export function isIgnoredPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return IGNORED_INDEX_PATHS.some((prefix) => normalized.startsWith(prefix) || normalized.includes(`/${prefix}`)) || normalized === ".DS_Store";
}

export function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Detects prebuilt static bundles (index.html + assets/js/*.mjs chunks + site.json). */
export function isCompiledAsset(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  if (!/\.(m?js|cjs)$/.test(normalized)) return false;
  if (/\/assets\/js\//.test(normalized)) return true;
  if (normalized.startsWith("assets/js/")) return true;
  if (/\.min\.js$/.test(normalized)) return true;
  if (/\/dist\//.test(normalized) || normalized.startsWith("dist/")) return true;
  if (/[-.][a-f0-9]{6,}\.(m?js)$/.test(normalized)) return true;
  return false;
}

export function isSourceFile(path: string, allFiles: ProjectFile[]): boolean {
  if (isCompiledAsset(path)) return false;
  const normalized = path.toLowerCase();
  if (/\.(html?|css|scss|sass|less|json|md|txt|svg)$/.test(normalized)) return true;
  if (/\.(tsx?|jsx?|mjs|cjs|vue|svelte)$/.test(normalized)) {
    // JS/TS inside a prebuilt static bundle is compiled; elsewhere it is source.
    const prebuilt = allFiles.some((f) => f.path === "index.html") && allFiles.some((f) => isCompiledAsset(f.path));
    if (prebuilt && !/\.(ts|tsx)$/.test(normalized) && !normalized.includes("src/") && !normalized.includes("app/")) return false;
    return true;
  }
  return false;
}

export function isPrebuiltStaticProject(files: ProjectFile[]): boolean {
  return files.some((f) => f.path === "index.html") && files.some((f) => isCompiledAsset(f.path));
}

export function sourceVsCompiledSummary(files: ProjectFile[]): { projectType: "prebuilt-static" | "static-html" | "vite" | "next" | "node" | "unknown"; sourceFiles: string[]; compiledFiles: string[] } {
  const pkg = files.find((f) => f.path === "package.json");
  let hasNext = false;
  let hasVite = false;
  let hasNode = false;
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
      const deps = { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) };
      hasNext = Boolean(deps.next);
      hasVite = Boolean(deps.vite);
      hasNode = Boolean(parsed.scripts?.start || parsed.scripts?.dev || parsed.scripts?.build);
    } catch {
      // invalid package.json is handled elsewhere
    }
  }
  const compiled = files.filter((f) => isCompiledAsset(f.path)).map((f) => f.path);
  const source = files.filter((f) => !isCompiledAsset(f.path) && !isIgnoredPath(f.path) && !isSensitivePath(f.path)).map((f) => f.path);
  let projectType: "prebuilt-static" | "static-html" | "vite" | "next" | "node" | "unknown" = "unknown";
  if (hasNext) projectType = "next";
  else if (hasVite) projectType = "vite";
  else if (hasNode) projectType = "node";
  else if (isPrebuiltStaticProject(files)) projectType = "prebuilt-static";
  else if (files.some((f) => f.path === "index.html" || f.path.endsWith(".html"))) projectType = "static-html";
  return { projectType, sourceFiles: source, compiledFiles: compiled };
}
