import { validateProjectPath } from "@getlayers/shared";
import { isSensitivePath } from "@getlayers/context-security";

export interface PreviewAssetRow {
  path: string;
  mime_type: string;
  content_base64: string;
}

export interface PreviewSignedParams {
  org: string;
  exp: string;
  token: string;
  uid: string | null;
}

export function escapePreviewHtml(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function previewCsp(): string {
  return [
    "sandbox allow-scripts allow-forms allow-popups allow-modals",
    "default-src 'none'",
    "img-src data: blob: 'self' https: http:",
    "media-src data: blob: 'self' https: http:",
    "style-src 'unsafe-inline' 'self' data: https: http:",
    "script-src 'unsafe-inline'",
    "font-src data: 'self' https: http:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

export function previewErrorPage(message: string, status: number): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preview unavailable</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#060606;color:#f5f5f5;font-family:system-ui,sans-serif}main{text-align:center;max-width:420px;padding:32px}h1{font-size:28px;letter-spacing:-.03em;margin:0 0 10px;font-weight:500}p{color:#9c9c9c;line-height:1.6;margin:0}</style></head><body><main><h1>Preview unavailable</h1><p>${escapePreviewHtml(message)}</p></main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Frame-Options": "SAMEORIGIN" } },
  );
}

export function previewAssetUrl(projectId: string, assetPath: string, params: PreviewSignedParams): string {
  const search = new URLSearchParams({ org: params.org, exp: params.exp, token: params.token });
  if (params.uid) search.set("uid", params.uid);
  const encoded = assetPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  return `/preview/${encodeURIComponent(projectId)}/asset/${encoded}?${search.toString()}`;
}

export function previewPageUrl(projectId: string, pagePath: string, params: PreviewSignedParams): string {
  const search = new URLSearchParams({ org: params.org, exp: params.exp, token: params.token });
  if (params.uid) search.set("uid", params.uid);
  const encoded = pagePath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  return `/preview/${encodeURIComponent(projectId)}/${encoded}?${search.toString()}`;
}

function normalizeRef(raw: string): string {
  let value = raw.trim();
  try { value = decodeURIComponent(value); } catch { /* keep raw */ }
  value = value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  return value;
}

function mimeForPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".ico")) return "image/x-icon";
  if (lower.endsWith(".woff2")) return "font/woff2";
  if (lower.endsWith(".woff")) return "font/woff";
  if (lower.endsWith(".ttf")) return "font/ttf";
  if (lower.endsWith(".otf")) return "font/otf";
  if (lower.endsWith(".txt") || lower.endsWith(".md")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

export function mimeTypeForPreviewPath(path: string): string {
  return mimeForPath(path);
}

export function inlineLinkedAssets(htmlInput: string, files: Array<{ path: string; content: string }>): string {
  let html = htmlInput;
  const byPath = new Map(files.map((file) => [file.path.replace(/\\/g, "/"), file]));
  for (const file of files) {
    const path = file.path.replace(/\\/g, "/");
    if (/\.css$/i.test(path)) {
      const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`<link\\b[^>]*href=["'](?:\\./|/)?${escaped}(?:\\?[^"']*)?["'][^>]*>`, "gi");
      html = html.replace(re, () => `<style data-source="${escapePreviewHtml(path)}">${file.content}</style>`);
    }
    if (/\.m?js$/i.test(path)) {
      const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`<script\\b([^>]*)src=["'](?:\\./|/)?${escaped}(?:\\?[^"']*)?["']([^>]*)></script>`, "gi");
      html = html.replace(re, (_match, before: string, after: string) => {
        const attrs = `${before} ${after}`;
        const isModule = /\btype=["']module["']/i.test(attrs);
        return `<script${isModule ? ' type="module"' : ""} data-source="${escapePreviewHtml(path)}">${file.content.replace(/<\/script/gi, "<\\/script")}</script>`;
      });
    }
  }
  void byPath;
  return html;
}

/**
 * Rewrites local asset references to inline data URIs (works in opaque-origin
 * sandboxed iframes without CSP 'self' ambiguity) and local page links to
 * signed preview subpage URLs. Binary assets come from project_assets rows.
 */
export function rewritePreviewHtml(input: {
  html: string;
  projectId: string;
  params: PreviewSignedParams;
  files: Array<{ path: string; content: string }>;
  assets: PreviewAssetRow[];
}): string {
  let html = inlineLinkedAssets(input.html, input.files);
  const assetMap = new Map<string, { mime: string; dataUri: string }>();
  for (const asset of input.assets) {
    if (!asset.path || !asset.content_base64) continue;
    const clean = asset.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (isSensitivePath(clean)) continue;
    const mime = asset.mime_type || mimeForPath(clean);
    const entry = { mime, dataUri: `data:${mime};base64,${asset.content_base64}` };
    assetMap.set(clean, entry);
    if (clean.startsWith("public/")) assetMap.set(clean.slice("public/".length), entry);
  }
  // Also support SVG and binary assets (stored as data URIs) kept as project files.
  for (const file of input.files) {
    if (/\.svg$/i.test(file.path)) {
      const clean = file.path.replace(/\\/g, "/");
      const dataUri = file.content.startsWith("data:") ? file.content : `data:image/svg+xml;base64,${Buffer.from(file.content, "utf8").toString("base64")}`;
      const entry = { mime: "image/svg+xml", dataUri };
      assetMap.set(clean, entry);
      if (clean.startsWith("public/")) assetMap.set(clean.slice("public/".length), entry);
    } else if (file.content.startsWith("data:") && /\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg)$/i.test(file.path)) {
      const clean = file.path.replace(/\\/g, "/");
      const mimeMatch = /^data:([^;,]+)/i.exec(file.content);
      const entry = { mime: mimeMatch?.[1] ?? mimeForPath(clean), dataUri: file.content };
      assetMap.set(clean, entry);
      if (clean.startsWith("public/")) assetMap.set(clean.slice("public/".length), entry);
    }
  }
  const lookupAsset = (raw: string) => {
    if (/^(?:data:|https?:|blob:|mailto:|tel:|javascript:|#)/i.test(raw.trim())) return null;
    const normalized = normalizeRef(raw.split(/[?#]/)[0] ?? "");
    return assetMap.get(normalized) ?? null;
  };
  // url(...) in inline style / style blocks (fonts/background images).
  html = html.replace(/url\((['"]?)([^'")]+)\1\)/gi, (match, _quote: string, ref: string) => {
    const found = lookupAsset(ref);
    return found ? `url("${found.dataUri}")` : match;
  });
  // src="..." and href="..." for assets; page links get signed subpage URLs.
  html = html.replace(/\b(src|href)=(["'])([^"']+)\2/gi, (match, attr: string, quote: string, raw: string) => {
    const value = raw.trim();
    if (!value || value.startsWith("#") || /^(?:data:|blob:|https?:|mailto:|tel:)/i.test(value)) return match;
    const cleanPath = normalizeRef(value.split(/[?#]/)[0] ?? "");
    if (!cleanPath) return match;
    const asset = assetMap.get(cleanPath);
    if (asset) return `${attr}=${quote}${asset.dataUri}${quote}`;
    const lowerAttr = attr.toLowerCase();
    if (lowerAttr === "href" && !/\.(?:css|js|mjs|json|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf)$/i.test(cleanPath)) {
      const file = input.files.find((entry) => entry.path === cleanPath || entry.path === `${cleanPath}.html` || entry.path === `${cleanPath}/index.html`);
      if (file) {
        const pagePath = file.path.endsWith("/index.html") ? `${cleanPath}/` : file.path;
        return `${attr}=${quote}${previewPageUrl(input.projectId, pagePath, input.params)}${quote}`;
      }
    }
    return match;
  });
  return html;
}

export function resolvePreviewPagePath(files: Array<{ path: string }>, rawPath: string): string | null {
  const clean = normalizeRef(rawPath);
  if (clean.includes("..") || isSensitivePath(clean)) return null;
  const candidates = !clean
    ? ["index.html"]
    : clean.endsWith("/")
      ? [`${clean}index.html`]
      : clean === "index.html" || /\.[a-z0-9]+$/i.test(clean)
        ? [clean]
        : [clean, `${clean}.html`, `${clean}/index.html`];
  for (const candidate of candidates) {
    try {
      const validated = validateProjectPath(candidate);
      if (files.some((file) => file.path === validated)) return validated;
    } catch {
      // try next candidate
    }
  }
  return null;
}
