import type { ProjectFile } from "./source-vs-compiled";
import { isIgnoredPath, isSensitivePath } from "./source-vs-compiled";

export interface LanguageSummary {
  languages: Record<string, number>;
  entryPoints: string[];
  routes: Array<{ path: string; file: string; kind: "page" | "api" | "html" }>;
  assets: string[];
}

function languageOf(path: string): string | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".css") || lower.endsWith(".scss")) return "css";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "typescript";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".jsx")) return "javascript";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".md")) return "markdown";
  if (lower.endsWith(".sql")) return "sql";
  if (lower.endsWith(".py")) return "python";
  if (lower.endsWith(".go")) return "go";
  if (lower.endsWith(".svg")) return "svg";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "yaml";
  return null;
}

export function detectLanguages(files: ProjectFile[]): LanguageSummary {
  const languages: Record<string, number> = {};
  const entryPoints = new Set<string>();
  const routes: Array<{ path: string; file: string; kind: "page" | "api" | "html" }> = [];
  const assets: string[] = [];

  for (const file of files) {
    if (isIgnoredPath(file.path) || isSensitivePath(file.path)) continue;
    const lang = languageOf(file.path);
    if (lang) languages[lang] = (languages[lang] ?? 0) + 1;
    const path = file.path.replace(/\\/g, "/");
    const lower = path.toLowerCase();
    if (path === "index.html" || path === "package.json" || path === "site.json" || /(^|\/)(main|index|app|server)\.(tsx?|jsx?|mjs)$/.test(path)) {
      entryPoints.add(path);
    }
    if (lower.startsWith("app/") && /\/page\.(tsx?|jsx?)$/.test(lower)) {
      const routePath = "/" + path.slice(4).replace(/\/page\.(tsx?|jsx?)$/, "").replace(/\/+$/, "");
      routes.push({ path: routePath === "/" ? "/" : routePath, file: path, kind: "page" });
    }
    if (lower.startsWith("app/api/") && /\/route\.(tsx?|jsx?)$/.test(lower)) {
      routes.push({ path: "/" + path.slice(4).replace(/\/route\.(tsx?|jsx?)$/, ""), file: path, kind: "api" });
    }
    if (lower.startsWith("pages/") && /\.(tsx?|jsx?)$/.test(lower) && !lower.startsWith("pages/api/")) {
      routes.push({ path: "/" + path.slice(6).replace(/\.(tsx?|jsx?)$/, ""), file: path, kind: "page" });
    }
    if (lower.endsWith(".html") && path !== "index.html") {
      routes.push({ path: "/" + path.replace(/\.html?$/, ""), file: path, kind: "html" });
    }
    if (/\.(css|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|mjs|js)$/i.test(lower) && (lower.startsWith("assets/") || lower.includes("/assets/") || lower.endsWith(".css"))) {
      assets.push(path);
    }
  }
  return {
    languages,
    entryPoints: Array.from(entryPoints).sort(),
    routes: routes.sort((a, b) => a.path.localeCompare(b.path)),
    assets: Array.from(new Set(assets)).sort(),
  };
}
