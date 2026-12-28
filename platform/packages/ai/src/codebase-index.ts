import type { FileLike } from "./local-engine";

function stripTags(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function uniqueSample(items: string[], max: number, maxLen = 80): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.replace(/\s+/g, " ").trim().slice(0, maxLen);
    if (!clean || clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Builds a compact, backend-only structural index of a template/project so even
 * small text-only LLMs understand every page's layout, branding, colors, copy,
 * and editable hooks without a vision model or massive raw bundle dumps.
 */
export function buildCodebaseIndex(files: FileLike[]): string {
  const fileLines = files.slice(0, 60).map((f) => `- ${f.path} (${f.content.length} bytes)`);
  const index = files.find((f) => f.path === "index.html") ?? files.find((f) => /\.html?$/i.test(f.path));
  if (!index) {
    return `CODEBASE INDEX:\nFiles (${files.length}):\n${fileLines.join("\n")}`;
  }

  const html = index.content;
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch?.[1] ? stripTags(titleMatch[1]).slice(0, 120) : "(none)";

  const headings = uniqueSample(
    [...html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map((m) => stripTags(m[1] ?? "")),
    12,
    100,
  );
  const ctas = uniqueSample(
    [...html.matchAll(/<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/gi)]
      .map((m) => stripTags(m[1] ?? ""))
      .filter((t) => t.length >= 2 && t.length <= 40),
    12,
    40,
  );
  const sections = uniqueSample(
    [...html.matchAll(/<section\b([^>]*)>/gi)].map((m) => {
      const attrs = m[1] ?? "";
      const id = /id="([^"]+)"/i.exec(attrs)?.[1];
      const dataSec = /data-section="([^"]+)"/i.exec(attrs)?.[1];
      const cls = /class="([^"]+)"/i.exec(attrs)?.[1]?.split(/\s+/)[0];
      return dataSec ? `data-section=${dataSec}` : id ? `#${id}` : cls ? `.${cls}` : "";
    }),
    12,
    48,
  );
  const cssVars = uniqueSample(
    [...html.matchAll(/(--[a-zA-Z0-9_-]{2,40})\s*:/g)].map((m) => m[1] ?? ""),
    20,
    42,
  );
  const colors = uniqueSample(
    [...html.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => (m[0] ?? "").toLowerCase()),
    12,
    12,
  );
  const dataEdits = uniqueSample(
    [...html.matchAll(/data-edit="([^"]+)"/g)].map((m) => m[1] ?? ""),
    16,
    40,
  );

  const visibleExcerpt = stripTags(html).slice(0, 700);
  const parts = [
    `CODEBASE INDEX (${files.length} files):`,
    fileLines.join("\n"),
    `Page title: ${title}`,
    headings.length ? `Headings: ${headings.map((h) => `"${h}"`).join(" | ")}` : "",
    ctas.length ? `Buttons/Links: ${ctas.map((c) => `"${c}"`).join(" | ")}` : "",
    sections.length ? `Sections: ${sections.join(", ")}` : "",
    dataEdits.length ? `data-edit hooks: ${dataEdits.join(", ")}` : "data-edit hooks: (none — edit HTML text/title/style directly)",
    cssVars.length ? `CSS vars: ${cssVars.join(", ")}` : "",
    colors.length ? `Hex colors: ${colors.join(", ")}` : "",
    visibleExcerpt ? `Visible text excerpt: "${visibleExcerpt}"` : "",
  ].filter(Boolean);

  return parts.join("\n");
}
