const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  sol: "/",
  tab: "\t",
  newline: "\n",
};

/** Decodes named and numeric HTML entities for URL scheme checks. */
export function decodeHtmlEntities(value: string): string {
  return String(value ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);?/gi, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith("#")) {
      const code = parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function normalizeSchemeText(value: string): string {
  return decodeHtmlEntities(value)
    // Strip ASCII whitespace/control characters (e.g. java&#x09;script:).
    .replace(/[\u0000-\u0020\u007f-\u00a0\u200b-\u200f\u2028\u2029]+/g, "")
    .toLowerCase();
}

export function containsDangerousUrlScheme(value: string): boolean {
  const normalized = normalizeSchemeText(value);
  return /(?:javascript|vbscript|livescript):/.test(normalized) || /data:text\/html/.test(normalized);
}

interface HtmlTagAttribute {
  name: string;
  value: string;
}

function parseTagAttributes(raw: string): HtmlTagAttribute[] {
  const attrs: HtmlTagAttribute[] = [];
  const re = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  const limit = Math.min(raw.length, 16_000);
  const input = raw.slice(0, limit);
  while ((match = re.exec(input))) {
    const name = (match[1] ?? "").toLowerCase();
    if (!name || attrs.length >= 200) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.push({ name, value });
  }
  return attrs;
}

function isExternalResourceUrl(value: string): boolean {
  const decoded = decodeHtmlEntities(value).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!decoded) return false;
  if (/^[\\/]{2}/.test(decoded)) return true;
  return /^[a-z][a-z0-9+.-]*:/i.test(decoded);
}

/**
 * Validates every HTML document in a generated project for unsafe external
 * script/style resources and obfuscated dangerous URL schemes.
 */
export function validateHtmlDocument(filePath: string, html: string, maxBytes = 1_500_000): string[] {
  const issues: string[] = [];
  if (html.length > maxBytes) issues.push(`${filePath} exceeds the ${(maxBytes / 1024 / 1024).toFixed(1)} MB limit.`);
  if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) issues.push(`${filePath} is not a complete HTML document.`);
  if (!/<title>[^<]+<\/title>/i.test(html)) issues.push(`${filePath} is missing a <title> element.`);
  if (!/<meta[^>]+name=["']viewport["']/i.test(html)) issues.push(`${filePath} is missing a responsive viewport meta tag.`);
  if (containsDangerousUrlScheme(html)) issues.push(`javascript: URLs are not allowed (${filePath}).`);

  const tagRe = /<(script|link|base)\b([^>]*)>/gi;
  let tagMatch: RegExpExecArray | null;
  let examined = 0;
  while ((tagMatch = tagRe.exec(html)) && examined < 500) {
    examined += 1;
    const tag = (tagMatch[1] ?? "").toLowerCase();
    const attrs = parseTagAttributes(tagMatch[2] ?? "");
    const getAttr = (name: string) => attrs.find((attr) => attr.name === name)?.value ?? null;
    if (tag === "script") {
      const src = getAttr("src");
      if (src !== null && isExternalResourceUrl(src)) {
        issues.push(`External <script src> is not allowed in generated sites (${filePath}).`);
        break;
      }
    } else if (tag === "link") {
      const rel = (getAttr("rel") ?? "").toLowerCase();
      const href = getAttr("href");
      if (href !== null && rel.split(/\s+/).includes("stylesheet") && isExternalResourceUrl(href)) {
        issues.push(`External stylesheets are not allowed (${filePath}).`);
        break;
      }
    } else if (tag === "base") {
      const href = getAttr("href");
      if (href !== null && isExternalResourceUrl(href)) {
        issues.push(`External <base href> is not allowed (${filePath}).`);
        break;
      }
    }
  }
  return issues;
}
