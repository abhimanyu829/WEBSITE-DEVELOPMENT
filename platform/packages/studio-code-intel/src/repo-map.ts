import type { ProjectFile } from "./source-vs-compiled";
import { sha256, sourceVsCompiledSummary } from "./source-vs-compiled";

export interface FileSymbols {
  headings?: string[];
  cssSelectors?: string[];
  cssVars?: string[];
  dataEditHooks?: string[];
  sections?: string[];
  jsExports?: string[];
}

function unique(items: string[], max = 30): string[] {
  return Array.from(new Set(items.map((item) => item.trim()).filter(Boolean))).slice(0, max);
}

export function extractFileSymbols(file: ProjectFile): FileSymbols {
  const content = file.content;
  const lower = file.path.toLowerCase();
  const symbols: FileSymbols = {};
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    symbols.headings = unique([...content.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map((m) => (m[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")), 24);
    symbols.sections = unique([...content.matchAll(/data-section=["']([^"']+)["']/gi)].map((m) => m[1] ?? ""), 24);
    symbols.dataEditHooks = unique([...content.matchAll(/data-edit=["']([^"']+)["']/gi)].map((m) => m[1] ?? ""), 24);
    symbols.cssSelectors = unique([...content.matchAll(/([^{}<>]+)\{[^{}]*\}/g)].map((m) => (m[1] ?? "").trim().split(/\s+/).slice(0, 4).join(" ")), 24);
    symbols.cssVars = unique([...content.matchAll(/(--[a-zA-Z0-9_-]{1,40})\s*:/g)].map((m) => m[1] ?? ""), 30);
  } else if (lower.endsWith(".css") || lower.endsWith(".scss")) {
    symbols.cssSelectors = unique([...content.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => (m[1] ?? "").trim().split(/\s+/).slice(0, 4).join(" ")), 30);
    symbols.cssVars = unique([...content.matchAll(/(--[a-zA-Z0-9_-]{1,40})\s*:/g)].map((m) => m[1] ?? ""), 30);
  } else if (/\.(m?js|cjs|tsx?|jsx?)$/.test(lower)) {
    symbols.jsExports = unique([...content.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\s+([A-Za-z0-9_$]+)/g)].map((m) => m[1] ?? ""), 24);
  } else if (lower.endsWith(".json")) {
    try {
      const parsed = JSON.parse(content) as Record<string, unknown>;
      symbols.headings = Object.keys(parsed).slice(0, 20);
    } catch {
      // ignore malformed json
    }
  }
  return symbols;
}

/** Builds a compact, deterministic repository map that always fits a small context window. */
export function buildRepoMap(input: { files: ProjectFile[]; generatedAt?: string; indexVersion?: number }): { repoMap: string; fileHashes: Record<string, string>; symbols: Record<string, FileSymbols>; languages: string[]; entryPoints: string[]; assets: string[]; projectType: string } {
  const summary = sourceVsCompiledSummary(input.files);
  const fileHashes: Record<string, string> = {};
  const symbols: Record<string, FileSymbols> = {};
  const lines: string[] = [];
  lines.push(`PROJECT TYPE: ${summary.projectType}`);
  lines.push(`FILES: ${input.files.length} (${summary.sourceFiles.length} source, ${summary.compiledFiles.length} compiled)`);
  lines.push(`ENTRY POINTS: ${summary.projectType === "unknown" ? "(none detected)" : summary.sourceFiles.filter((p) => p === "index.html" || p === "package.json" || p === "site.json" || /(^|\/)(main|app|server)\./.test(p)).join(", ") || "index.html"}`);
  lines.push("FILE TREE:");
  for (const file of input.files.slice(0, 80)) {
    const hash = sha256(file.content);
    fileHashes[file.path] = hash;
    const compiled = summary.compiledFiles.includes(file.path);
    lines.push(`- ${file.path} (${file.content.length} bytes, sha256:${hash.slice(0, 10)}${compiled ? ", compiled" : ""})`);
  }
  const index = input.files.find((f) => f.path === "index.html");
  if (index) {
    const sym = extractFileSymbols(index);
    symbols["index.html"] = sym;
    const html = index.content;
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, " ").trim();
    if (title) lines.push(`TITLE: ${title}`);
    if (sym.headings?.length) lines.push(`HEADINGS: ${sym.headings.slice(0, 8).join(" | ")}`);
    if (sym.sections?.length) lines.push(`SECTIONS: ${sym.sections.slice(0, 12).join(", ")}`);
    if (sym.dataEditHooks?.length) lines.push(`EDIT HOOKS: ${sym.dataEditHooks.join(", ")}`);
    if (sym.cssVars?.length) lines.push(`CSS VARS: ${sym.cssVars.slice(0, 16).join(", ")}`);
    const colors = Array.from(new Set([...html.matchAll(/#[0-9a-fA-F]{3,6}\b/g)].map((m) => m[0].toLowerCase()))).slice(0, 12);
    if (colors.length) lines.push(`HEX COLORS: ${colors.join(", ")}`);
  }
  const site = input.files.find((f) => f.path === "site.json");
  if (site) {
    lines.push(`SITE CONFIG Bytes: ${site.content.length}`);
    symbols["site.json"] = extractFileSymbols(site);
  }
  const styleFiles = input.files.filter((f) => /\.(css|scss)$/i.test(f.path));
  for (const css of styleFiles.slice(0, 5)) {
    const sym = extractFileSymbols(css);
    symbols[css.path] = sym;
    lines.push(`CSS ${css.path}: vars=${(sym.cssVars ?? []).slice(0, 12).join(",") || "none"} selectors=${(sym.cssSelectors ?? []).slice(0, 8).join(" | ") || "none"}`);
  }
  return {
    repoMap: lines.join("\n"),
    fileHashes,
    symbols,
    languages: Object.keys(summary.sourceFiles.reduce<Record<string, true>>((acc, path) => {
      const ext = path.split(".").pop()?.toLowerCase() ?? "other";
      acc[ext] = true;
      return acc;
    }, {})),
    entryPoints: ["index.html", "package.json", "site.json"].filter((p) => input.files.some((f) => f.path === p)),
    assets: input.files.filter((f) => /\.(css|svg|png|jpe?g|webp|gif|avif|ico|woff2?|mjs|js)$/i.test(f.path)).map((f) => f.path).slice(0, 60),
    projectType: summary.projectType,
  };
}
