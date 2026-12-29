import type { AiEditPlan, AiOperation } from "@getlayers/shared";

export interface FileLike {
  path: string;
  content: string;
}

const NAMED_COLORS: Record<string, string> = {
  "emerald green": "#10b981",
  emerald: "#10b981",
  "electric blue": "#0b5cff",
  cobalt: "#0b0bf7",
  navy: "#101a33",
  midnight: "#0b1020",
  charcoal: "#1b1b1b",
  "off white": "#f4f1ea",
  "off-white": "#f4f1ea",
  cream: "#f3f0e8",
  beige: "#e9e3d6",
  ivory: "#f6f2e8",
  black: "#0b0b0b",
  white: "#ffffff",
  blue: "#2563eb",
  green: "#16a34a",
  lime: "#c8ff3d",
  yellow: "#facc15",
  amber: "#f59e0b",
  gold: "#e6c067",
  orange: "#f97316",
  red: "#ef4444",
  crimson: "#dc2626",
  rose: "#f43f5e",
  pink: "#ec4899",
  purple: "#8b5cf6",
  violet: "#7c3aed",
  teal: "#14b8a6",
  cyan: "#06b6d4",
  "sky blue": "#38bdf8",
  brown: "#8b5e3c",
  grey: "#6b7280",
  gray: "#6b7280",
  silver: "#cbd5e1",
};

const NAMED_COLOR_KEYS = Object.keys(NAMED_COLORS).sort((a, b) => b.length - a.length);

const SECTION_ALIASES: Record<string, string> = {
  story: "story",
  quote: "story",
  work: "work",
  project: "work",
  projects: "work",
  portfolio: "work",
  services: "services",
  service: "services",
  pricing: "pricing",
  price: "pricing",
  plans: "pricing",
  plan: "pricing",
  features: "features",
  feature: "features",
  product: "features",
  platform: "features",
  rooms: "rooms",
  room: "rooms",
  suites: "rooms",
  suite: "rooms",
  stay: "rooms",
  experience: "experience",
  contact: "contact",
  shop: "shop",
  products: "shop",
  about: "about",
  hero: "hero",
  customers: "customers",
  testimonials: "customers",
};

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function cleanValue(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/[.!?,;:]+$/g, "")
    .trim();
  return cleaned.length >= 1 ? cleaned.slice(0, 140) : null;
}

function extractValue(prompt: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = pattern.exec(prompt);
    if (match?.[1]) {
      const value = cleanValue(match[1]);
      if (value) return value;
    }
  }
  return null;
}

function findColor(text: string): string | null {
  const hex = /#[0-9a-fA-F]{6}\b/.exec(text)?.[0] ?? /#[0-9a-fA-F]{3}\b/.exec(text)?.[0];
  if (hex) return hex.toLowerCase();
  const lower = text.toLowerCase();
  for (const name of NAMED_COLOR_KEYS) {
    const pattern = new RegExp(`(^|[^a-z])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`);
    if (pattern.test(lower)) return NAMED_COLORS[name]!;
  }
  return null;
}

function pickColorForPrompt(prompt: string): { variable: string; value: string; label: string } | null {
  const lower = prompt.toLowerCase();
  let variable: string | null = null;
  let label = "";
  if (/(background|canvas|page colou?r|page bg|body colou?r)/.test(lower)) {
    variable = "--bg";
    label = "background";
  } else if (/(accent|primary|brand colou?r|button colou?r|highlight colou?r)/.test(lower)) {
    variable = "--accent";
    label = "accent";
  } else if (/(secondary|supporting colou?r|second colou?r|highlight)/.test(lower)) {
    variable = "--accent-2";
    label = "secondary accent";
  } else if (/(text colou?r|font colou?r|ink colou?r)/.test(lower)) {
    variable = "--ink";
    label = "text";
  } else if (/colou?r/.test(lower) && !/headline|button|cta|text to/i.test(lower)) {
    variable = "--accent";
    label = "accent";
  }
  if (!variable) return null;
  const value = findColor(prompt);
  if (!value) return null;
  return { variable, value, label };
}

function replaceVar(html: string, variable: string, value: string): { next: string; search: string; replace: string } | null {
  const re = new RegExp(`(${variable.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\s*:\\s*)([^;}]+)([;}])`);
  const match = re.exec(html);
  if (!match) return null;
  const search = match[0];
  const replace = `${match[1]}${value}${match[3]}`;
  return { next: html.split(search).join(replace), search, replace };
}

// Stops a captured field value at the end of its clause so one prompt can
// contain several changes ("change the button to Start free and change the
// subheadline to Ship faster"). The negative lookbehind on names prevents
// "headline" from matching inside "subheadline".
const CLAUSE_END = String.raw`(?=$|[.!?](?:\s+|$)|\s+and\s+(?:change|make|update|rewrite|use|hide|show|set|switch|remove|turn|add)\b|[,;]\s*(?:and\s+)?(?:change|make|update|rewrite|use|hide|show|set|switch|remove|turn|add)\b)`;
const EDIT_VERBS = "change|make|rewrite|update";
const FIELD_VALUE = "(?:to|say|says|should say|should be)\\s+[\"'“”‘’]?(.+?)[\"'“”‘’]?" + CLAUSE_END;

function fieldPattern(names: string, optionalSuffix = false): RegExp {
  const suffix = optionalSuffix ? "(?:\\s+(?:label|text))?" : "";
  return new RegExp(`(?<![a-z-])(?:${names})${suffix}\\s+${FIELD_VALUE}`, "i");
}

function verbFieldPattern(names: string, optionalSuffix = false): RegExp {
  const suffix = optionalSuffix ? "(?:\\s+(?:label|text))?" : "";
  return new RegExp(`(?:${EDIT_VERBS})\\s+(?:the\\s+)?(?:${names})${suffix}\\s+(?:to|as|into)\\s+[\"'“”‘’]?(.+?)[\"'“”‘’]?${CLAUSE_END}`, "i");
}

function replaceEditable(html: string, key: string, value: string): { next: string; search: string; replace: string } | null {
  const re = new RegExp(`(<([a-z0-9]+)\\b[^>]*data-edit="${key}"[^>]*>)([\\s\\S]*?)(<\\/\\2>)`, "i");
  const match = re.exec(html);
  if (!match) return null;
  const search = match[0];
  const replace = `${match[1]}${escapeHtml(value)}${match[4]}`;
  return { next: html.split(search).join(replace), search, replace };
}

function toggleSection(html: string, section: string, hide: boolean): { next: string; search: string; replace: string } | null {
  const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<[a-z0-9]+\\b[^>]*data-section="${escaped}"[^>]*>`, "i");
  const match = re.exec(html);
  if (!match) return null;
  const tag = match[0];
  if (hide && /style="[^"]*display\s*:\s*none/i.test(tag)) return null;
  let replaced: string;
  if (hide) {
    replaced = /style="/i.test(tag) ? tag.replace(/style="/i, 'style="display:none;') : tag.replace(/>$/, ' style="display:none">');
  } else {
    replaced = tag.replace(/\s*style="[^"]*display\s*:\s*none;?[^"]*"/i, "").replace(/\s*style=""/i, "");
  }
  if (replaced === tag) return null;
  return { next: html.split(tag).join(replaced), search: tag, replace: replaced };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i]![0] = i;
  for (let j = 0; j <= n; j += 1) dp[0]![j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
    }
  }
  return dp[m]![n]!;
}

/**
 * Injects or updates a compact <style id="studio-theme-overrides"> block in <head>
 * so visual edits (accent, background, text, font, radius) visibly apply to ANY
 * real HTML/ZIP/GitHub template even when it lacks --accent/--bg CSS variables.
 */
function upsertThemeRule(html: string, cssRule: string, marker: string): { next: string; search: string; replace: string } | null {
  const blockRe = /<style\b[^>]*id="studio-theme-overrides"[^>]*>([\s\S]*?)<\/style>/i;
  const existing = blockRe.exec(html);
  const line = `/* studio:${marker} */ ${cssRule}`;
  if (existing) {
    const oldBlock = existing[0];
    const body = existing[1] ?? "";
    const markerRe = new RegExp(`/\\* studio:${escapeRegExp(marker)} \\*/[^\\n]*`);
    const nextBody = markerRe.test(body) ? body.replace(markerRe, line) : `${body.trimEnd()}\n${line}\n`;
    const newBlock = `<style id="studio-theme-overrides">\n${nextBody.trim()}\n</style>`;
    if (oldBlock === newBlock) return null;
    return { next: html.replace(oldBlock, () => newBlock), search: oldBlock, replace: newBlock };
  }
  const styleBlock = `<style id="studio-theme-overrides">\n${line}\n</style>\n</head>`;
  if (/<\/head>/i.test(html)) {
    const search = /<\/head>/i.exec(html)![0];
    return { next: html.replace(search, () => styleBlock), search, replace: styleBlock };
  }
  return null;
}

function preserveCase(source: string, replacement: string): string {
  if (source === source.toUpperCase() && source.length > 1) return replacement.toUpperCase();
  if (source[0] === source[0]?.toUpperCase() && replacement[0]) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function resolveFuzzyWordInText(html: string, target: string): string {
  const lower = target.toLowerCase();
  const visible = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  if (new RegExp(`\\b${escapeRegExp(lower)}\\b`, "i").test(visible)) return target;
  if (target.length < 3 || target.includes(" ")) return target;
  const counts = new Map<string, number>();
  for (const m of visible.matchAll(/\b[A-Za-z][A-Za-z0-9]{2,30}\b/g)) {
    const w = m[0];
    if (!w) continue;
    counts.set(w.toLowerCase(), (counts.get(w.toLowerCase()) ?? 0) + 1);
  }
  let best: { word: string; dist: number; count: number } | null = null;
  for (const [word, count] of counts.entries()) {
    const dist = levenshtein(lower, word);
    if (dist <= 1 && Math.abs(word.length - lower.length) <= 1) {
      if (!best || dist < best.dist || (dist === best.dist && count > best.count)) {
        best = { word, dist, count };
      }
    }
  }
  return best ? best.word : target;
}

/**
 * Safely replaces text only inside visible text nodes (outside tags, <script>,
 * <style>, and HTML comments) so attributes, URLs, and JS bundles stay intact.
 */
function replaceVisibleText(html: string, fromRaw: string, toRaw: string): { next: string; count: number; matched: string } | null {
  const matched = resolveFuzzyWordInText(html, fromRaw);
  const wordBoundary = /^[A-Za-z0-9]+$/.test(matched);
  const re = new RegExp(wordBoundary ? `\\b${escapeRegExp(matched)}\\b` : escapeRegExp(matched), "gi");
  let count = 0;
  let inSkipTag = false;
  const parts = html.split(/(<!--[\s\S]*?-->|<[^>]+>)/g);
  const nextParts = parts.map((part) => {
    if (!part) return part;
    if (part.startsWith("<!--")) return part;
    if (part.startsWith("<")) {
      if (/^<(script|style|noscript|svg)\b/i.test(part) && !/\/>$/.test(part)) inSkipTag = true;
      else if (/^<\/(script|style|noscript|svg)\b/i.test(part)) inSkipTag = false;
      return part;
    }
    if (inSkipTag) return part;
    return part.replace(re, (hit) => {
      count += 1;
      return escapeHtml(preserveCase(hit, toRaw));
    });
  });
  if (count === 0) return null;
  return { next: nextParts.join(""), count, matched };
}

function parseRenameRequest(prompt: string): { from: string; to: string } | null {
  const patterns = [
    /(?:make\s+changes?(?:\s+(?:to|in|of))?|change|update|rename|replace|switch)\s+(?:the\s+)?(?:(?:brand|site|website|company|project|app|template)\s+)?(?:name\s+(?:of|from)\s+)?["'“”‘’]?([A-Za-z0-9][A-Za-z0-9 ._-]{1,40}?)["'“”‘’]?\s+(?:to|with|into|as|by)\s+(?:other\s+|another\s+|new\s+|the\s+)?["'“”‘’]?([A-Za-z0-9][A-Za-z0-9 ._-]{1,50}?)["'“”‘’]?(?=$|[.!?,;]|(?:\s+and\s+))/i,
    /(?:change|update|rename)\s+["'“”‘’]?([A-Za-z0-9][A-Za-z0-9 ._-]{1,40}?)["'“”‘’]?\s+(?:name|title|brand)\s+(?:to|into|as)\s+(?:other\s+|another\s+|new\s+|the\s+)?["'“”‘’]?([A-Za-z0-9][A-Za-z0-9 ._-]{1,50}?)["'“”‘’]?(?=$|[.!?,;]|(?:\s+and\s+))/i,
  ];
  for (const re of patterns) {
    const m = re.exec(prompt);
    const from = cleanValue(m?.[1]);
    const to = cleanValue(m?.[2]);
    if (!from || !to) continue;
    if (/^(accent|background|color|colour|theme|headline|title|subheadline|subtitle|button|cta|font|corner|radius|mode)$/i.test(from)) continue;
    if (from.toLowerCase() === to.toLowerCase()) continue;
    return { from, to };
  }
  return null;
}

function replaceFirstTagText(html: string, tagName: "h1" | "button", value: string): { next: string; search: string; replace: string } | null {
  const re = new RegExp(`(<${tagName}\\b[^>]*>)([^<]{1,200})(<\\/${tagName}>)`, "i");
  const m = re.exec(html);
  if (!m) return null;
  const search = m[0];
  const replace = `${m[1]}${escapeHtml(value)}${m[3]}`;
  if (search === replace) return null;
  return { next: html.replace(search, () => replace), search, replace };
}

/**
 * The built-in admin-controlled model. It performs deterministic, safe edits
 * against the CSS variables and data-edit / data-section hooks that every
 * GetLayers template exposes. It needs no API key and runs in milliseconds.
 */
export function planWithLocalEngine(input: { prompt: string; files: FileLike[] }): AiEditPlan {
  const { prompt, files } = input;
  const index = files.find((f) => f.path === "index.html");
  if (!index) {
    return {
      message: "This project has no index.html to edit yet. Create an index.html file first, then ask me to restyle it.",
      operations: [],
    };
  }
  let html = index.content;
  const operations: AiOperation[] = [];
  const done: string[] = [];
  const lower = prompt.toLowerCase();

  const apply = (change: { next: string; search: string; replace: string } | null, summary: string, log: string) => {
    if (!change || change.search === change.replace) return false;
    html = change.next;
    operations.push({ op: "replace_in_file", path: "index.html", search: change.search, replace: change.replace, summary });
    done.push(log);
    return true;
  };

  // Theme shortcuts
  if (/\b(dark mode|dark theme|make it dark|black background|darker)\b/.test(lower) && !findColor(prompt)) {
    const bgOk = apply(replaceVar(html, "--bg", "#080807"), "Set dark background", "switched the canvas to a deep dark theme");
    apply(replaceVar(html, "--ink", "#f4f1ea"), "Set light text for dark theme", "kept text legible on dark");
    if (!bgOk) {
      apply(upsertThemeRule(html, "html, body { background-color: #080807 !important; color: #f4f1ea !important; }", "theme"), "Apply dark theme override", "switched the canvas to a deep dark theme");
    }
  } else if (/\b(light mode|light theme|make it light|brighter)\b/.test(lower) && !findColor(prompt)) {
    const bgOk = apply(replaceVar(html, "--bg", "#f6f3ec"), "Set light background", "switched the canvas to a warm light theme");
    apply(replaceVar(html, "--ink", "#111111"), "Set dark text for light theme", "set dark text for contrast");
    if (!bgOk) {
      apply(upsertThemeRule(html, "html, body { background-color: #f6f3ec !important; color: #111111 !important; }", "theme"), "Apply light theme override", "switched the canvas to a warm light theme");
    }
  }

  // Colour edits (works with CSS vars OR any real HTML template via safe style override)
  const colorChoice = pickColorForPrompt(prompt);
  if (colorChoice) {
    const updated = apply(replaceVar(html, colorChoice.variable, colorChoice.value), `Set ${colorChoice.label} to ${colorChoice.value}`, `set the ${colorChoice.label} to ${colorChoice.value}`);
    if (!updated) {
      const rule =
        colorChoice.variable === "--bg"
          ? `html, body { background-color: ${colorChoice.value} !important; }`
          : colorChoice.variable === "--ink"
            ? `html, body { color: ${colorChoice.value} !important; }`
            : `:root { ${colorChoice.variable}: ${colorChoice.value} !important; } [class*="btn"], [class*="cta"], button[type="submit"], [class*="accent"] { background-color: ${colorChoice.value} !important; border-color: ${colorChoice.value} !important; } a:hover { color: ${colorChoice.value} !important; } ::selection { background: ${colorChoice.value} !important; color: #fff !important; }`;
      apply(upsertThemeRule(html, rule, colorChoice.variable), `Set ${colorChoice.label} override to ${colorChoice.value}`, `set the ${colorChoice.label} to ${colorChoice.value}`);
    }
  }

  // Brand / visible text rename (works on ANY HTML/ZIP/GitHub template safely)
  const rename = parseRenameRequest(prompt);
  if (rename) {
    const replaced = replaceVisibleText(html, rename.from, rename.to);
    if (replaced) {
      operations.push({
        op: "update_file",
        path: "index.html",
        content: replaced.next,
        summary: `Rename “${replaced.matched}” to “${rename.to}” (${replaced.count} occurrence${replaced.count === 1 ? "" : "s"})`,
      });
      html = replaced.next;
      done.push(`replaced “${replaced.matched}” with “${rename.to}” (${replaced.count} place${replaced.count === 1 ? "" : "s"})`);
    }
  }

  // Headline
  const headlineNames = "headline|hero title|main title";
  const headline = extractValue(prompt, [verbFieldPattern(headlineNames), fieldPattern(headlineNames)]);
  if (headline) {
    const ok = apply(replaceEditable(html, "headline", headline), "Update hero headline", `changed the headline to “${headline}”`);
    if (!ok) apply(replaceFirstTagText(html, "h1", headline), "Update first H1 headline", `changed the main heading to “${headline}”`);
  }

  // Document title (e.g. "Change the title to Abhibhi")
  const titleValue = extractValue(prompt, [verbFieldPattern("title"), fieldPattern("title")]);
  if (titleValue) {
    const titleMatch = /<title\b[^>]*>[\s\S]*?<\/title>/i.exec(html);
    if (titleMatch) {
      const search = titleMatch[0];
      const replace = `<title>${escapeHtml(titleValue)}</title>`;
      if (search !== replace) apply({ next: html.split(search).join(replace), search, replace }, "Update document title", `changed the page title to “${titleValue}”`);
    }
  }

  // Subheadline
  const subheadlineNames = "subheadline|sub-headline|subtitle|hero description";
  const subheadline = extractValue(prompt, [verbFieldPattern(subheadlineNames), fieldPattern(subheadlineNames)]);
  if (subheadline) {
    apply(replaceEditable(html, "subheadline", subheadline), "Update hero subheadline", "rewrote the supporting hero copy");
  }

  // CTA label
  const ctaNames = "button|cta|call to action";
  const cta = extractValue(prompt, [verbFieldPattern(ctaNames, true), fieldPattern(ctaNames, true)]);
  if (cta) {
    const ok = apply(replaceEditable(html, "cta-label", cta), "Update primary CTA label", `changed the main button to “${cta}”`);
    if (!ok) apply(replaceFirstTagText(html, "button", cta), "Update primary button text", `changed the main button to “${cta}”`);
  }

  // Section title
  const sectionTitleNames = "section (?:title|heading)";
  const sectionTitle = extractValue(prompt, [verbFieldPattern(sectionTitleNames), fieldPattern(sectionTitleNames)]);
  if (sectionTitle) {
    apply(replaceEditable(html, "section-title", sectionTitle), "Update section heading", "updated the section heading");
  }

  // Footer note
  const footerNoteNames = "footer note|footer text";
  const footerNote = extractValue(prompt, [verbFieldPattern(footerNoteNames), fieldPattern(footerNoteNames)]);
  if (footerNote) {
    apply(replaceEditable(html, "footer-note", footerNote), "Update footer note", "updated the footer note");
  }

  // Section visibility
  const hideMatch = /(?:hide|remove|drop|turn off)\s+(?:the\s+)?([a-z0-9 /-]+?)(?:\s+section)?(?:[.!]|$)/i.exec(prompt);
  const showMatch = /(?:show|unhide|reveal|bring back|restore)\s+(?:the\s+)?([a-z0-9 /-]+?)(?:\s+section)?(?:[.!]|$)/i.exec(prompt);
  if (hideMatch || showMatch) {
    const hide = Boolean(hideMatch);
    const raw = cleanValue((hide ? hideMatch?.[1] : showMatch?.[1]) ?? "")?.toLowerCase().replace(/\s+section$/, "").trim() ?? "";
    const section = SECTION_ALIASES[raw] ?? raw.replace(/\s+/g, "-");
    const change = toggleSection(html, section, hide);
    if (change) {
      apply(change, `${hide ? "Hide" : "Show"} ${section} section`, `${hide ? "hid" : "brought back"} the ${section} section`);
    }
  }

  // Corner rounding
  if (/\b(more rounded|rounder|round the corners|softer corners|pill corners)\b/.test(lower)) {
    apply(replaceVar(html, "--radius", "32px"), "Increase corner radius", "softened the corner radius");
  } else if (/\b(sharper|square corners|less rounded|straight corners|no rounded corners)\b/.test(lower)) {
    apply(replaceVar(html, "--radius", "4px"), "Reduce corner radius", "sharpened the corner radius");
  }

  // Display font style
  if (/\b(serif font|serif typeface|use a serif|editorial serif)\b/.test(lower)) {
    const ok = apply(replaceVar(html, "--font-display", "'Georgia', 'Times New Roman', serif"), "Switch display font to serif", "switched the display type to a serif");
    if (!ok) apply(upsertThemeRule(html, "h1, h2, h3, body { font-family: 'Georgia', 'Times New Roman', serif !important; }", "font"), "Apply serif font override", "switched the display type to a serif");
  } else if (/\b(mono font|monospace|mono typeface|technical font)\b/.test(lower)) {
    const ok = apply(replaceVar(html, "--font-display", "ui-monospace, 'Cascadia Code', Consolas, monospace"), "Switch display font to mono", "switched the display type to a monospace");
    if (!ok) apply(upsertThemeRule(html, "h1, h2, h3, body { font-family: ui-monospace, 'Cascadia Code', Consolas, monospace !important; }", "font"), "Apply monospace font override", "switched the display type to a monospace");
  } else if (/\b(go back to sans|sans serif font|use onest|modern sans)\b/.test(lower)) {
    const ok = apply(replaceVar(html, "--font-display", "'Onest', system-ui, sans-serif"), "Switch display font to Onest", "restored the Onest display type");
    if (!ok) apply(upsertThemeRule(html, "h1, h2, h3, body { font-family: 'Onest', system-ui, sans-serif !important; }", "font"), "Apply sans font override", "restored the Onest display type");
  }

  if (operations.length === 0) {
    const sectionNames = [...html.matchAll(/data-section="([^"]+)"/g)].map((m) => m[1]).filter((v, i, a) => a.indexOf(v) === i);
    const editable = [...html.matchAll(/data-edit="([^"]+)"/g)].map((m) => m[1]).filter((v, i, a) => a.indexOf(v) === i);
    return {
      message:
        `I couldn't map that to a visual change yet. I can edit ${editable.join(", ") || "headline, copy and CTA"} and toggle these sections: ${sectionNames.join(", ") || "none"}. ` +
        "Try: “make the accent emerald green and change the headline to Made for motion.”, “use a serif font”, or “hide the pricing section”.",
      operations: [],
    };
  }

  if (operations.length > 12) operations.length = 12;
  const summary = `${done.slice(0, 5).join(", ")}${done.length > 5 ? ` and ${done.length - 5} more tweak${done.length - 5 > 1 ? "s" : ""}` : ""}. Your preview is updated — publish when you're ready, or ask for another pass.`;
  return {
    message: summary.charAt(0).toUpperCase() + summary.slice(1),
    operations,
  };
}
