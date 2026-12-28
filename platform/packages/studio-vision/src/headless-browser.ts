import { createHash } from "node:crypto";
import { analyzeBackgroundCss, checkDarkBackground, type DarkBackgroundCheck, type Rgb } from "./pixel-checks";
import { extractVisibleText } from "./text-checks";
import type { ProjectFileLike } from "./types";

export interface DomElementSummary {
  tag: string;
  id: string | null;
  className: string | null;
  text: string;
  attributes: Record<string, string>;
}

export interface DomSnapshot {
  title: string;
  visibleText: string;
  elements: DomElementSummary[];
  computedStyles: Record<string, string>;
  background: ReturnType<typeof analyzeBackgroundCss>;
}

export interface ScreenshotResult {
  viewport: { name: "desktop" | "mobile" | string; width: number; height: number };
  width: number;
  height: number;
  dominantColor: string;
  meanLuminance: number;
  whiteRatio: number;
  pixelSamples: Rgb[];
  summary: string;
  checksum: string;
}

export interface HeadlessBrowserAdapter {
  goto(path: string): Promise<{ path: string; ok: boolean }>;
  screenshot(options?: { viewport?: "desktop" | "mobile" | string; fullPage?: boolean }): Promise<ScreenshotResult>;
  inspectDom(options?: { selector?: string }): Promise<DomSnapshot>;
  getConsoleErrors(): Promise<string[]>;
  click(selector: string): Promise<{ clicked: boolean; target?: string; error?: string }>;
  close(): Promise<void>;
}

const VIEWPORT_SIZES: Record<string, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 900, height: 1100 },
  mobile: { width: 375, height: 812 },
};

function parseAttributes(input: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of input.matchAll(/([a-zA-Z0-9_:-]+)\s*=\s*["']([^"']*)["']/g)) {
    attrs[match[1]!.toLowerCase()] = match[2] ?? "";
  }
  return attrs;
}

/** Static deterministic DOM snapshot built from the project's index.html + CSS (linear tag scan). */
export function buildDomSnapshot(input: { html: string; files?: ProjectFileLike[]; selector?: string }): DomSnapshot {
  const html = String(input.html ?? "");
  const title = extractVisibleText(/<title[^>]*>([\s\S]{0,500}?)<\/title>/i.exec(html)?.[1] ?? "");
  const elements: DomElementSummary[] = [];
  const TAG_SET = new Set(["header", "nav", "main", "section", "article", "h1", "h2", "h3", "button", "a", "form", "input", "footer", "div"]);
  const lower = html.toLowerCase();
  let cursor = 0;
  let examined = 0;
  while (cursor < html.length && elements.length < 160 && examined < 20_000) {
    const open = html.indexOf("<", cursor);
    if (open < 0) break;
    const next = html.charAt(open + 1);
    if (!/[a-zA-Z]/.test(next)) {
      cursor = open + 1;
      continue;
    }
    const nameMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)\b/.exec(html.slice(open, Math.min(html.length, open + 32)));
    if (!nameMatch) {
      cursor = open + 1;
      continue;
    }
    const tagName = (nameMatch[1] ?? "").toLowerCase();
    if (!TAG_SET.has(tagName)) {
      cursor = open + nameMatch[0].length;
      continue;
    }
    examined += 1;
    const openEnd = html.indexOf(">", open + nameMatch[0].length);
    if (openEnd < 0) break;
    const attrs = parseAttributes(html.slice(open + nameMatch[0].length, openEnd));
    const close = lower.indexOf(`</${tagName}`, openEnd + 1);
    const inner = close < 0 ? "" : html.slice(openEnd + 1, Math.min(close, openEnd + 4001));
    const text = extractVisibleText(inner).slice(0, 180);
    if (!input.selector || matchesSelector(tagName, attrs, input.selector)) {
      elements.push({ tag: tagName, id: attrs.id ?? null, className: attrs.class ?? null, text, attributes: attrs });
    }
    cursor = openEnd + 1;
  }
  const cssFiles = (input.files ?? []).filter((f) => /\.css$/i.test(f.path)).map((f) => ({ path: f.path, content: f.content }));
  const background = analyzeBackgroundCss({ html, cssFiles });
  const bodyStyle = /<body\b[^>]*style=["']([^"']*)["']/i.exec(html)?.[1] ?? "";
  const computedStyles: Record<string, string> = {
    "body.backgroundColor": background.effectiveBackgroundHex,
    "html.backgroundColor": background.effectiveBackgroundHex,
    ...(background.rootVars["--bg"] ? { "body.backgroundVar": background.rootVars["--bg"] } : {}),
    ...(bodyStyle ? { "body.inlineStyle": bodyStyle.slice(0, 200) } : {}),
  };
  return { title, visibleText: extractVisibleText(html).slice(0, 4000), elements, computedStyles, background };
}

function matchesSelector(tag: string, attrs: Record<string, string>, selector: string): boolean {
  const clean = selector.trim().toLowerCase();
  if (!clean) return true;
  const tagMatch = /^([a-z0-9]+)/.exec(clean)?.[1];
  if (tagMatch && tagMatch !== tag) return false;
  for (const idMatch of clean.matchAll(/#([a-z0-9_-]+)/g)) {
    if (attrs.id?.toLowerCase() !== idMatch[1]) return false;
  }
  for (const classMatch of clean.matchAll(/\.([a-z0-9_-]+)/g)) {
    const classes = (attrs.class ?? "").toLowerCase().split(/\s+/);
    if (!classes.includes(classMatch[1]!)) return false;
  }
  for (const attrMatch of clean.matchAll(/\[([a-z0-9_-]+)=["']?([^"'\]]+)["']?\]/g)) {
    if (attrs[attrMatch[1]!.toLowerCase()] !== attrMatch[2]) return false;
  }
  return true;
}

/**
 * Deterministic headless-browser adapter operating on the project HTML/CSS.
 * Runs inside the sandbox boundary: navigation is limited to project-internal
 * paths and no external network access is performed.
 */
export function createStaticHeadlessBrowser(input: { html: string; files?: ProjectFileLike[]; consoleErrors?: string[]; previewBaseUrl?: string }): HeadlessBrowserAdapter {
  let currentHtml = input.html;
  let currentPath = "/";
  const consoleErrors = [...(input.consoleErrors ?? [])];
  const files = input.files ?? [];

  const internalPath = (path: string): string => {
    const value = String(path ?? "/").trim();
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//") || value.includes("..") || value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error("External navigation is disabled inside the preview sandbox.");
    }
    return value.startsWith("/") ? value : `/${value}`;
  };

  return {
    async goto(path: string) {
      currentPath = internalPath(path);
      if (currentPath === "/" || currentPath === "/index.html") {
        currentHtml = files.find((f) => f.path === "index.html")?.content ?? input.html;
      } else {
        const routeFile = files.find((f) => f.path === `about.html` && currentPath.startsWith("/about"))
          ?? files.find((f) => f.path === currentPath.replace(/^\//, ""));
        if (!routeFile) {
          const aboutSection = /<section\b[^>]*\b(?:id|data-section)=["']about["']/i.test(currentHtml) || /\bAbout\b/i.test(extractVisibleText(currentHtml));
          if (currentPath.startsWith("/about") && aboutSection) return { path: currentPath, ok: true };
          return { path: currentPath, ok: false };
        }
        currentHtml = routeFile.content;
      }
      return { path: currentPath, ok: true };
    },
    async screenshot(options = {}) {
      const viewportName = options.viewport ?? "desktop";
      const size = VIEWPORT_SIZES[viewportName] ?? VIEWPORT_SIZES.desktop!;
      const background = analyzeBackgroundCss({ html: currentHtml, cssFiles: files.filter((f) => /\.css$/i.test(f.path)) });
      const check: DarkBackgroundCheck = checkDarkBackground(background.pixels);
      const checksum = createHash("sha256").update(`${viewportName}:${currentHtml}`).digest("hex").slice(0, 16);
      const summary = `viewport=${viewportName} ${size.width}x${size.height} background=${background.effectiveBackgroundHex} luminance=${check.meanLuminance.toFixed(1)} whiteRatio=${(check.whiteRatio * 100).toFixed(0)}% text="${extractVisibleText(currentHtml).slice(0, 120)}"`;
      return {
        viewport: { name: viewportName, width: size.width, height: size.height },
        width: size.width,
        height: size.height,
        dominantColor: background.effectiveBackgroundHex,
        meanLuminance: check.meanLuminance,
        whiteRatio: check.whiteRatio,
        pixelSamples: background.pixels,
        summary,
        checksum,
      };
    },
    async inspectDom(options = {}) {
      return buildDomSnapshot({ html: currentHtml, files, ...(options.selector ? { selector: options.selector } : {}) });
    },
    async getConsoleErrors() {
      return [...consoleErrors];
    },
    async click(selector: string) {
      const snapshot = buildDomSnapshot({ html: currentHtml, files, selector });
      const target = snapshot.elements.find((element) => element.tag === "button" || element.tag === "a");
      if (!target) return { clicked: false, error: `No interactive element matches ${selector}.` };
      const href = target.attributes.href;
      const handler = target.attributes.onclick;
      if (target.tag === "a") {
        if (!href || href === "#" || /^javascript:/i.test(href)) return { clicked: false, target: target.text, error: "Link has no working destination." };
        return { clicked: true, target: target.text || href };
      }
      if (!handler && target.attributes.type !== "submit") return { clicked: false, target: target.text, error: "Button has no click handler." };
      return { clicked: true, target: target.text };
    },
    async close() {
      // deterministic adapter has no resources to release
    },
  };
}

export { VIEWPORT_SIZES };
