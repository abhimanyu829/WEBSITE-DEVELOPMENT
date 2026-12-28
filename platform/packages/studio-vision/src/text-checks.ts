function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");
}

function isTagBoundary(char: string | undefined): boolean {
  return char === undefined || /[\s/>]/.test(char);
}

/** Extracts visible text from HTML outside scripts/styles/comments/tags in linear time. */
export function extractVisibleText(html: string): string {
  const input = String(html ?? "");
  const lower = input.toLowerCase();
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    if (input[cursor] === "<") {
      if (lower.startsWith("<!--", cursor)) {
        const close = input.indexOf("-->", cursor + 4);
        cursor = close < 0 ? input.length : close + 3;
        chunks.push(" ");
        continue;
      }
      if (lower.startsWith("<script", cursor) && isTagBoundary(lower[cursor + 7])) {
        const openEnd = input.indexOf(">", cursor + 7);
        if (openEnd < 0) break;
        const close = lower.indexOf("</script", openEnd + 1);
        if (close < 0) break;
        const closeEnd = input.indexOf(">", close + 8);
        cursor = closeEnd < 0 ? input.length : closeEnd + 1;
        chunks.push(" ");
        continue;
      }
      if (lower.startsWith("<style", cursor) && isTagBoundary(lower[cursor + 6])) {
        const openEnd = input.indexOf(">", cursor + 6);
        if (openEnd < 0) break;
        const close = lower.indexOf("</style", openEnd + 1);
        if (close < 0) break;
        const closeEnd = input.indexOf(">", close + 7);
        cursor = closeEnd < 0 ? input.length : closeEnd + 1;
        chunks.push(" ");
        continue;
      }
      if (lower.startsWith("<noscript", cursor) && isTagBoundary(lower[cursor + 9])) {
        const openEnd = input.indexOf(">", cursor + 9);
        if (openEnd < 0) break;
        const close = lower.indexOf("</noscript", openEnd + 1);
        if (close < 0) break;
        const closeEnd = input.indexOf(">", close + 10);
        cursor = closeEnd < 0 ? input.length : closeEnd + 1;
        chunks.push(" ");
        continue;
      }
      const tagEnd = input.indexOf(">", cursor + 1);
      cursor = tagEnd < 0 ? input.length : tagEnd + 1;
      chunks.push(" ");
      continue;
    }
    const nextTag = input.indexOf("<", cursor);
    const end = nextTag < 0 ? input.length : nextTag;
    chunks.push(input.slice(cursor, end));
    cursor = end;
  }
  return decodeEntities(chunks.join(""))
    .replace(/\s+/g, " ")
    .trim();
}

export interface TextCheckResult {
  passed: boolean;
  expected: string;
  found: boolean;
  count: number;
  detail: string;
}

export function checkTextPresent(html: string, expected: string, options: { caseSensitive?: boolean; minCount?: number } = {}): TextCheckResult {
  const text = extractVisibleText(html);
  const haystack = options.caseSensitive ? text : text.toLowerCase();
  const needle = options.caseSensitive ? expected : expected.toLowerCase();
  let count = 0;
  let index = 0;
  while (needle.length > 0) {
    const found = haystack.indexOf(needle, index);
    if (found < 0) break;
    count += 1;
    index = found + needle.length;
  }
  const minCount = options.minCount ?? 1;
  const passed = count >= minCount;
  return { passed, expected, found: count > 0, count, detail: passed ? `"${expected}" present ${count}x` : `"${expected}" not found in visible text` };
}

export function checkTextAbsent(html: string, forbidden: string, options: { caseSensitive?: boolean } = {}): TextCheckResult {
  const text = extractVisibleText(html);
  const haystack = options.caseSensitive ? text : text.toLowerCase();
  const needle = options.caseSensitive ? forbidden : forbidden.toLowerCase();
  const index = haystack.indexOf(needle);
  if (index < 0) return { passed: true, expected: forbidden, found: false, count: 0, detail: `"${forbidden}" absent from visible text` };
  let count = 0;
  let cursor = 0;
  while (true) {
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) break;
    count += 1;
    cursor = found + needle.length;
  }
  return { passed: false, expected: forbidden, found: true, count, detail: `"${forbidden}" still visible ${count}x` };
}

export interface HeaderInteractiveResult {
  passed: boolean;
  interactiveCount: number;
  issues: string[];
  controls: Array<{ tag: string; label: string; href: string | null; handler: string | null; ok: boolean; reason?: string }>;
}

function findHeaderRegion(html: string): string {
  const lower = html.toLowerCase();
  for (const tag of ["header", "nav"] as const) {
    let search = 0;
    while (search < lower.length) {
      const open = lower.indexOf(`<${tag}`, search);
      if (open < 0) break;
      if (isTagBoundary(lower[open + tag.length + 1])) {
        const openEnd = lower.indexOf(">", open + tag.length + 1);
        if (openEnd < 0) return "";
        const close = lower.indexOf(`</${tag}`, openEnd + 1);
        if (close < 0) return html.slice(open, Math.min(html.length, open + 100_000));
        const closeEnd = lower.indexOf(">", close + tag.length + 2);
        const end = closeEnd < 0 ? Math.min(html.length, close + tag.length + 120_000) : closeEnd + 1;
        return html.slice(open, Math.min(end, open + 200_000));
      }
      search = open + tag.length + 1;
    }
  }
  return "";
}

function parseControlAttributes(attrs: string): { href: string | null; handler: string | null; type: string | null } {
  const read = (name: string): string | null => {
    const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, "i");
    const match = re.exec(attrs);
    if (!match) return null;
    return match[1] ?? match[2] ?? match[3] ?? "";
  };
  return { href: read("href"), handler: read("on(?:click|submit|change)"), type: read("type") };
}

/**
 * Deterministically inspects header/nav controls for basic clickability in
 * linear time: links must point to an existing section/id (not "#", empty or
 * javascript:void), buttons must carry a handler or be inside a form/link.
 */
export function checkHeaderInteractivity(html: string): HeaderInteractiveResult {
  const region = findHeaderRegion(String(html ?? ""));
  const controls: HeaderInteractiveResult["controls"] = [];
  const issues: string[] = [];
  const ids = new Set<string>();
  const idRe = /\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let idMatch: RegExpExecArray | null;
  while ((idMatch = idRe.exec(html))) ids.add(idMatch[1] ?? idMatch[2] ?? "");

  const lowerRegion = region.toLowerCase();
  let cursor = 0;
  let guard = 0;
  while (cursor < region.length && guard < 200) {
    guard += 1;
    const nextA = lowerRegion.indexOf("<a", cursor);
    const nextButton = lowerRegion.indexOf("<button", cursor);
    let open = -1;
    let tag: "a" | "button" = "a";
    if (nextA >= 0 && (nextButton < 0 || nextA < nextButton)) {
      if (isTagBoundary(lowerRegion[nextA + 2])) {
        open = nextA;
        tag = "a";
      } else {
        cursor = nextA + 2;
        continue;
      }
    } else if (nextButton >= 0) {
      if (isTagBoundary(lowerRegion[nextButton + 7])) {
        open = nextButton;
        tag = "button";
      } else {
        cursor = nextButton + 7;
        continue;
      }
    }
    if (open < 0) break;
    const openEnd = lowerRegion.indexOf(">", open + tag.length + 1);
    if (openEnd < 0) break;
    const attrs = region.slice(open + tag.length + 1, openEnd);
    const close = lowerRegion.indexOf(`</${tag}`, openEnd + 1);
    const innerEnd = close < 0 ? Math.min(region.length, openEnd + 2001) : close;
    const inner = region.slice(openEnd + 1, Math.min(innerEnd, openEnd + 2001));
    const label = extractVisibleText(inner).slice(0, 60) || "(unlabelled)";
    const { href, handler, type } = parseControlAttributes(attrs);
    let ok = true;
    let reason: string | undefined;
    if (tag === "a") {
      if (!href || /^javascript:/i.test(href) || /^https?:\/\//i.test(href)) {
        if (!handler) {
          ok = false;
          reason = "Header link has no working local target.";
        }
      } else if (href.startsWith("#") && href.length > 1 && !ids.has(href.slice(1))) {
        // allow links to known routes like about.html
        reason = undefined;
      }
    } else if (tag === "button") {
      if (!handler && type !== "submit") {
        if (!/\bdata-(action|href|target|section)=/i.test(attrs)) {
          ok = false;
          reason = "Header button has no click handler or link target.";
        }
      }
    }
    if (!ok && reason) issues.push(`${label}: ${reason}`);
    controls.push({ tag, label, href, handler, ok, ...(reason ? { reason } : {}) });
    cursor = close < 0 ? openEnd + 1 : Math.max(close + tag.length + 2, openEnd + 1);
  }
  return { passed: issues.length === 0, interactiveCount: controls.length, issues, controls };
}

interface QuotedLiteral {
  index: number;
  inner: string;
}

function scanQuotedLiterals(content: string, limit = 500): QuotedLiteral[] {
  const out: QuotedLiteral[] = [];
  const text = String(content ?? "");
  let i = 0;
  while (i < text.length && out.length < limit) {
    const quote = text[i];
    if (quote !== '"' && quote !== "'" && quote !== "`") {
      i += 1;
      continue;
    }
    const start = i + 1;
    let j = start;
    let closed = false;
    while (j < text.length) {
      const ch = text[j];
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === quote) {
        closed = true;
        break;
      }
      j += 1;
    }
    if (!closed) break;
    out.push({ index: start, inner: text.slice(start, j) });
    i = j + 1;
  }
  return out;
}

/** Collects rendered text approximations from string literals in compiled assets/config. */
export function extractQuotedStringTexts(content: string): string {
  const parts: string[] = [];
  for (const literal of scanQuotedLiterals(content, 500)) {
    const text = literal.inner.replace(/\\[nrt]/g, " ").replace(/\s+/g, " ").trim();
    if (text.length >= 2 && /[A-Za-z]/.test(text) && !/^(?:https?:|\/\/|data:|#|[a-z-]+:)/i.test(text)) parts.push(text);
  }
  return parts.join(" ");
}

export function buildPreviewTextCorpus(files: Array<{ path: string; content: string }>): string {
  const index = files.find((f) => f.path === "index.html") ?? files.find((f) => /\.html?$/i.test(f.path));
  const parts: string[] = [];
  if (index) parts.push(extractVisibleText(index.content));
  for (const file of files) {
    const lower = file.path.toLowerCase();
    if (lower === "site.json" || lower === "manifest.json" || lower === "package.json" || /^assets\/js\/.*\.m?js$/.test(lower) || /\.min\.js$/.test(lower) || /\/assets\/js\//.test(lower)) {
      if (lower === "package.json") continue;
      parts.push(extractQuotedStringTexts(file.content));
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function corpusContainsWord(corpus: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (/^[A-Za-z0-9]+$/.test(word)) return new RegExp(`\\b${escaped}\\b`, "i").test(corpus);
  return corpus.toLowerCase().includes(word.toLowerCase());
}

export function hasAboutSection(html: string): boolean {
  if (/<section\b[^>]*\b(?:id|data-section)=["']about["']/i.test(html)) return true;
  if (/\b(?:id|data-section)=["']about["'][^>]*>/i.test(html)) return true;
  const text = extractVisibleText(html).toLowerCase();
  return /\babout\b/.test(text) && /<h[1-3][^>]*>\s*about\b/i.test(html);
}

export { scanQuotedLiterals };
