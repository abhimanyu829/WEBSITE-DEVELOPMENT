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
    apply(replaceVar(html, "--bg", "#080807"), "Set dark background", "switched the canvas to a deep dark theme");
    apply(replaceVar(html, "--ink", "#f4f1ea"), "Set light text for dark theme", "kept text legible on dark");
  } else if (/\b(light mode|light theme|make it light|brighter)\b/.test(lower) && !findColor(prompt)) {
    apply(replaceVar(html, "--bg", "#f6f3ec"), "Set light background", "switched the canvas to a warm light theme");
    apply(replaceVar(html, "--ink", "#111111"), "Set dark text for light theme", "set dark text for contrast");
  }

  // Colour edits
  const colorChoice = pickColorForPrompt(prompt);
  if (colorChoice) {
    apply(replaceVar(html, colorChoice.variable, colorChoice.value), `Set ${colorChoice.label} to ${colorChoice.value}`, `set the ${colorChoice.label} to ${colorChoice.value}`);
  }

  // Headline
  const headlineNames = "headline|hero title|main title";
  const headline = extractValue(prompt, [verbFieldPattern(headlineNames), fieldPattern(headlineNames)]);
  if (headline) {
    apply(replaceEditable(html, "headline", headline), "Update hero headline", `changed the headline to “${headline}”`);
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
    apply(replaceEditable(html, "cta-label", cta), "Update primary CTA label", `changed the main button to “${cta}”`);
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
    apply(replaceVar(html, "--font-display", "'Georgia', 'Times New Roman', serif"), "Switch display font to serif", "switched the display type to a serif");
  } else if (/\b(mono font|monospace|mono typeface|technical font)\b/.test(lower)) {
    apply(replaceVar(html, "--font-display", "ui-monospace, 'Cascadia Code', Consolas, monospace"), "Switch display font to mono", "switched the display type to a monospace");
  } else if (/\b(go back to sans|sans serif font|use onest|modern sans)\b/.test(lower)) {
    apply(replaceVar(html, "--font-display", "'Onest', system-ui, sans-serif"), "Switch display font to Onest", "restored the Onest display type");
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
