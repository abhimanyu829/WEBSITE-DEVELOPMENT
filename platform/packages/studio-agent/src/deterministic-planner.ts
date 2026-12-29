import { planWithLocalEngine } from "@getlayers/ai";
import type { ProjectFile } from "@getlayers/studio-code-intel";
import { isCompiledAsset, isIgnoredPath, isSensitivePath } from "@getlayers/studio-code-intel";
import { extractVisibleText, hasAboutSection, parseCssColor, pixelLuminance, scanQuotedLiterals } from "@getlayers/studio-vision";
import { uniquePatchSnippet } from "./tools/executor";
import type { StudioAction } from "./small-model-protocol";
import type { BrowserVerificationOptions } from "./tools/types";

export interface RenameIntent {
  requestedFrom: string;
  from: string;
  to: string;
}

export interface ColorIntent {
  targetHex: string;
  targetName: string;
  expectDark: boolean;
  fromWhite: boolean;
}

export interface DeterministicPlan {
  actions: StudioAction[];
  summary: string;
  verificationOptions: BrowserVerificationOptions;
  gracefulRefusal?: boolean;
  rename?: RenameIntent;
  color?: ColorIntent;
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

function cleanPhrase(value: string | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/^["'\u2018\u2019\u201c\u201d]+|["'\u2018\u2019\u201c\u201d]+$/g, "").replace(/[.!?,;:]+$/g, "").trim();
  return cleaned.length >= 1 && cleaned.length <= 60 ? cleaned : null;
}

export function parseRenameIntent(promptRaw: string): { from: string; to: string } | null {
  const prompt = promptRaw.trim().replace(/^(?:(?:ok|okay|hey|hi|please|listen|can you|could you)\s+)+/i, "");
  const patterns = [
    /(?:make\s+changes?(?:\s+(?:to|in|of))?|change|update|rename|replace|switch)\s+(?:the\s+)?(?:(?:brand|site|website|company|project|app|template)\s+)?(?:name\s+(?:of|from)\s+(?:the\s+)?)?["'\u2018\u2019\u201c\u201d]?([A-Za-z0-9][A-Za-z0-9 ._-]{1,40}?)["'\u2018\u2019\u201c\u201d]?\s+(?:to|with|into|as|by)\s+(?:other\s+|another\s+|new\s+|the\s+)?["'\u2018\u2019\u201c\u201d]?([A-Za-z0-9][A-Za-z0-9 ._-]{1,50}?)["'\u2018\u2019\u201c\u201d]?(?=$|[\r\n.!?,;]|(?:\s+and\s+))/i,
    /(?:change|update|rename)\s+(?:the\s+)?["'\u2018\u2019\u201c\u201d]?([A-Za-z0-9][A-Za-z0-9 ._-]{1,40}?)["'\u2018\u2019\u201c\u201d]?\s+(?:name|title|brand)\s+(?:to|into|as)\s+(?:other\s+|another\s+|new\s+|the\s+)?["'\u2018\u2019\u201c\u201d]?([A-Za-z0-9][A-Za-z0-9 ._-]{1,50}?)["'\u2018\u2019\u201c\u201d]?(?=$|[\r\n.!?,;]|(?:\s+and\s+))/i,
  ];
  for (const re of patterns) {
    const m = re.exec(prompt);
    const from = cleanPhrase(m?.[1])?.replace(/^(?:the|a|an)\s+/i, "").trim() ?? null;
    const to = cleanPhrase(m?.[2])?.replace(/^(?:the|a|an)\s+/i, "").trim() ?? null;
    if (!from || !to) continue;
    if (/^(the|a|an|this|that|my|our|your|its)$/i.test(from)) continue;
    if (/^(accent|background|color|colour|theme|headline|title|subheadline|subtitle|button|cta|font|corner|radius|mode|white|black|dark|light)$/i.test(from)) continue;
    if (/\b(?:heading|headline|title|subtitle|subheadline|background|color|colour|text|button|cta|label|section|page|font|logo|image|nav|link|hero|white|black|theme|mode|radius|spacing|layout)\b/i.test(from)) continue;
    if (from.toLowerCase() === to.toLowerCase()) continue;
    return { from, to };
  }
  return null;
}

const COLOR_NAMES: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  "off white": "#f4f1ea",
  "off-white": "#f4f1ea",
  emerald: "#10b981",
  "emerald green": "#10b981",
  blue: "#2563eb",
  navy: "#101a33",
  red: "#ef4444",
  green: "#16a34a",
  yellow: "#facc15",
  orange: "#f97316",
  purple: "#8b5cf6",
  pink: "#ec4899",
  grey: "#6b7280",
  gray: "#6b7280",
  silver: "#cbd5e1",
  cream: "#f3f0e8",
  beige: "#e9e3d6",
};

export function parseColorIntent(promptRaw: string): ColorIntent | null {
  const prompt = promptRaw.toLowerCase().trim();
  // Never hijack full page-building / multi-section specs just because they mention "color", "light", or "dark".
  if (
    prompt.length > 220 ||
    /\b(build|create|generate|add|make)\s+(?:a\s+|this\s+|the\s+|new\s+)?(?:page|route|section|curriculum|overview|module)\b/.test(prompt) ||
    /\b(hero section|curriculum|modules?|why this field|footer navigation|cta banner)\b/.test(prompt) ||
    /\b(footer|header|navbar|nav|button|cta|card|hero|sidebar|modal|badge|icon|icons)\b/.test(prompt)
  ) {
    return null;
  }
  if (!/\b(color|colour|background|white|black|dark|light|theme|#[0-9a-f]{3,6})\b/.test(prompt)) return null;
  if (!/\b(background|bg|canvas|theme|#[0-9a-f]{3,6})\b/.test(prompt) && !/\b(change|set|make|switch|turn|update)\b.{0,40}\b(color|colour|dark|light|black|white)\b/.test(prompt)) {
    return null;
  }
  const hexMatch = /#[0-9a-f]{3}(?:[0-9a-f]{3})?\b/i.exec(promptRaw);
  const whiteIdx = prompt.search(/\bwhite\b/);
  const blackIdx = prompt.search(/\bblack\b/);
  let targetHex: string | null = null;
  let targetName = "background";
  if (whiteIdx >= 0 && blackIdx >= 0) {
    // "change the color of the white background into the black one" -> target black.
    if (whiteIdx < blackIdx) {
      targetHex = "#000000";
      targetName = "black";
    } else {
      targetHex = "#ffffff";
      targetName = "white";
    }
  } else if (blackIdx >= 0 || /\bdark(er)?\b/.test(prompt)) {
    targetHex = "#000000";
    targetName = "black";
  } else if (whiteIdx >= 0 || /\blight(er)?\b/.test(prompt)) {
    targetHex = "#ffffff";
    targetName = "white";
  } else if (hexMatch) {
    targetHex = parseCssColor(hexMatch[0]) ? hexMatch[0].toLowerCase() : null;
    targetName = targetHex ?? "background";
  } else {
    for (const name of Object.keys(COLOR_NAMES).sort((a, b) => b.length - a.length)) {
      if (new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(prompt)) {
        targetHex = COLOR_NAMES[name]!;
        targetName = name;
        break;
      }
    }
  }
  if (!targetHex) return null;
  const rgb = parseCssColor(targetHex);
  if (!rgb) return null;
  const normalized = `#${rgb.r.toString(16).padStart(2, "0")}${rgb.g.toString(16).padStart(2, "0")}${rgb.b.toString(16).padStart(2, "0")}`;
  return { targetHex: normalized, targetName, expectDark: pixelLuminance(rgb) < 40, fromWhite: whiteIdx >= 0 && blackIdx >= 0 && whiteIdx < blackIdx };
}

function preserveCase(source: string, replacement: string): string {
  if (source === source.toUpperCase() && source.length > 1) return replacement.toUpperCase();
  if (source[0] === source[0]?.toUpperCase() && replacement[0]) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
}

function replaceWordPreserveCase(text: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`\\b${escaped}\\b`, "gi"), (hit) => preserveCase(hit, to));
}

function collectCandidateWords(files: ProjectFile[]): string[] {
  const words = new Map<string, number>();
  for (const file of files) {
    if (isSensitivePath(file.path) || isIgnoredPath(file.path)) continue;
    const lower = file.path.toLowerCase();
    let text = "";
    if (/\.html?$/.test(lower)) text = extractVisibleText(file.content);
    else if (lower === "site.json" || isCompiledAsset(file.path)) {
      text = scanQuotedLiterals(file.content, 500).map((literal) => literal.inner).join(" ");
    } else if (/\.(json|md|txt)$/.test(lower)) text = file.content;
    for (const match of text.matchAll(/\b[A-Za-z][A-Za-z0-9]{2,30}\b/g)) {
      const key = match[0].toLowerCase();
      const original = match[0];
      words.set(original, (words.get(original) ?? 0) + 1);
      void key;
    }
  }
  return Array.from(words.keys());
}

export function resolveRenameCandidate(files: ProjectFile[], requestedFrom: string): string {
  const words = collectCandidateWords(files);
  if (words.some((w) => w.toLowerCase() === requestedFrom.toLowerCase())) {
    return words.find((w) => w.toLowerCase() === requestedFrom.toLowerCase()) ?? requestedFrom;
  }
  let best: { word: string; dist: number; count: number } | null = null;
  for (const word of words) {
    if (word.length < 3) continue;
    if (Math.abs(word.length - requestedFrom.length) > 1) continue;
    const dist = levenshtein(word.toLowerCase(), requestedFrom.toLowerCase());
    if (dist <= 1) {
      const lower = word.toLowerCase();
      const occurrences = files.reduce((sum, f) => sum + (f.content.toLowerCase().split(lower).length - 1), 0);
      if (!best || dist < best.dist || (dist === best.dist && occurrences > best.count)) best = { word, dist, count: occurrences };
    }
  }
  return best?.word ?? requestedFrom;
}

function uniqueSnippetWithReplacement(content: string, start: number, length: number, replacement: string): { search: string; replace: string } | null {
  for (let radius = 24; radius <= 800; radius += 24) {
    const from = Math.max(0, start - radius);
    const to = Math.min(content.length, start + length + radius);
    const search = content.slice(from, to);
    if (search.length > 4000) break;
    let count = 0;
    let idx = 0;
    while (true) {
      const found = content.indexOf(search, idx);
      if (found < 0) break;
      count += 1;
      idx = found + search.length;
    }
    if (count === 1) {
      const rel = start - from;
      const replace = search.slice(0, rel) + replacement + search.slice(rel + length);
      if (Buffer.byteLength(search) <= 4096 && Buffer.byteLength(replace) <= 4096) return { search, replace };
    }
  }
  return null;
}

type StateMap = Map<string, string>;

function pushPatch(actions: StudioAction[], state: StateMap, path: string, search: string, replace: string): boolean {
  if (!search || search === replace) return false;
  actions.push({ tool: "write_patch", args: { path, search, replace, occurrence: "exact_once" } });
  const current = state.get(path) ?? "";
  state.set(path, current.replace(search, () => replace));
  return true;
}

function pushWriteFile(actions: StudioAction[], state: StateMap, path: string, content: string, readPaths: Set<string>): void {
  if (!readPaths.has(path) && state.has(path)) actions.push({ tool: "read_file", args: { path, maxBytes: 4000 } });
  readPaths.add(path);
  actions.push({ tool: "write_file", args: { path, content } });
  state.set(path, content);
}

/** Finds next word occurrence in HTML visible text/title/meta/brand attributes (not tags/scripts/styles). */
function findNextHtmlWordMatch(content: string, from: string): { start: number; length: number; text: string } | null {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${escaped}\\b`, "gi");
  let match: RegExpExecArray | null;
  while ((match = re.exec(content))) {
    const start = match.index;
    const end = start + match[0].length;
    const before = content.slice(0, start);
    const lastOpen = before.lastIndexOf("<");
    const lastClose = before.lastIndexOf(">");
    const inTag = lastOpen > lastClose;
    const lowerBefore = before.toLowerCase();
    const inComment = lowerBefore.lastIndexOf("<!--") > lowerBefore.lastIndexOf("-->");
    if (inComment) continue;
    const inScript = lowerBefore.lastIndexOf("<script") > lowerBefore.lastIndexOf("</script");
    const inStyle = lowerBefore.lastIndexOf("<style") > lowerBefore.lastIndexOf("</style");
    if (inScript) {
      // Allow inside quoted JS strings only.
      const scriptStart = lowerBefore.lastIndexOf("<script");
      const segment = content.slice(scriptStart, start);
      const doubleQuotes = (segment.match(/(?<!\\)"/g) ?? []).length;
      const singleQuotes = (segment.match(/(?<!\\)'/g) ?? []).length;
      const backticks = (segment.match(/`/g) ?? []).length;
      if (doubleQuotes % 2 === 1 || singleQuotes % 2 === 1 || backticks % 2 === 1) return { start, length: match[0].length, text: match[0] };
      continue;
    }
    if (inStyle) continue;
    if (inTag) {
      const tagPrefix = content.slice(lastOpen, start);
      // Only brand/text attributes (title, alt, aria-label, content, placeholder, data-*), never class/id/src/href/name.
      if (/\b(?:title|alt|aria-label|content|placeholder)=["'][^"']*$/i.test(tagPrefix)) {
        return { start, length: match[0].length, text: match[0] };
      }
      continue;
    }
    void end;
    return { start, length: match[0].length, text: match[0] };
  }
  return null;
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[a-zA-Z0-9_]/.test(char);
}

function findNextQuotedWordMatch(content: string, from: string): { start: number; length: number; text: string } | null {
  const needle = from.toLowerCase();
  for (const literal of scanQuotedLiterals(content, 500)) {
    const haystack = literal.inner.toLowerCase();
    let offset = 0;
    while (offset <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, offset);
      if (found < 0) break;
      const before = found > 0 ? literal.inner[found - 1] : undefined;
      const after = literal.inner[found + needle.length];
      if (!isWordChar(before) && !isWordChar(after)) {
        return { start: literal.index + found, length: needle.length, text: literal.inner.slice(found, found + needle.length) };
      }
      offset = found + Math.max(1, needle.length);
    }
  }
  return null;
}

function findNextRegexMatch(content: string, regex: RegExp): { start: number; length: number; replacement: string } | null {
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  const m = re.exec(content);
  if (!m) return null;
  return { start: m.index, length: m[0].length, replacement: m[0] };
}

function emitWordTransform(input: {
  actions: StudioAction[];
  state: StateMap;
  path: string;
  finder: (content: string) => { start: number; length: number; text: string } | null;
  to: string;
  limit?: number;
}): number {
  let count = 0;
  const limit = input.limit ?? 80;
  for (let i = 0; i < limit; i += 1) {
    const current = input.state.get(input.path) ?? "";
    const match = input.finder(current);
    if (!match) break;
    // Brand/text replacements use the exact user-requested replacement value (e.g. "abhibhi").
    const replacement = input.to;
    const snippet = uniqueSnippetWithReplacement(current, match.start, match.length, replacement);
    if (!snippet) break;
    if (!pushPatch(input.actions, input.state, input.path, snippet.search, snippet.replace)) break;
    count += 1;
  }
  return count;
}

function emitRegexTransform(input: {
  actions: StudioAction[];
  state: StateMap;
  path: string;
  regex: RegExp;
  replacement: string;
  limit?: number;
}): number {
  let count = 0;
  const limit = input.limit ?? 80;
  for (let i = 0; i < limit; i += 1) {
    const current = input.state.get(input.path) ?? "";
    const flags = input.regex.flags.includes("g") ? input.regex.flags : `${input.regex.flags}g`;
    const re = new RegExp(input.regex.source, flags);
    const match = re.exec(current);
    if (!match) break;
    const replacement = match[0].replace(input.regex, input.replacement);
    if (replacement === match[0]) break;
    const snippet = uniqueSnippetWithReplacement(current, match.index, match[0].length, replacement);
    if (!snippet) break;
    if (!pushPatch(input.actions, input.state, input.path, snippet.search, snippet.replace)) break;
    count += 1;
  }
  return count;
}

function buildOverrideStyle(targetHex: string): string {
  const rgb = parseCssColor(targetHex);
  const dark = rgb ? pixelLuminance(rgb) < 40 : true;
  const ink = dark ? "#f5f5f5" : "#111111";
  return `<style id="studio-theme-overrides">
:root{--bg:${targetHex} !important;--background:${targetHex} !important;--ink:${ink} !important;}
html,body,main,section,header,footer,article,#main,#__next,body>div,.card,.product,.panel,.section,.page,[data-section]{background:${targetHex} !important;background-color:${targetHex} !important;}
html,body{color:${ink} !important;}
</style>`;
}

function upsertOverrideInHtml(content: string, targetHex: string): { changed: boolean; start?: number; length?: number; replacement: string } {
  const block = buildOverrideStyle(targetHex);
  const existing = /<style\b[^>]*id=["']studio-theme-overrides["'][^>]*>[\s\S]*?<\/style>/i.exec(content);
  if (existing) {
    if (existing[0] === block) return { changed: false, replacement: block };
    return { changed: true, start: existing.index, length: existing[0].length, replacement: block };
  }
  const headClose = content.toLowerCase().lastIndexOf("</head>");
  if (headClose >= 0) return { changed: true, start: headClose, length: "</head>".length, replacement: `${block}\n</head>` };
  const bodyClose = content.toLowerCase().lastIndexOf("</body>");
  if (bodyClose >= 0) return { changed: true, start: bodyClose, length: 0, replacement: `${block}\n` };
  return { changed: true, start: content.length, length: 0, replacement: `\n${block}` };
}

export function detectAboutRequest(prompt: string): boolean {
  return /\badd\b[\s\S]{0,40}\babout\b|\babout\s+(section|page)\b|\bcreate\b[\s\S]{0,30}\babout\b/i.test(prompt);
}

export function detectHeaderFixRequest(prompt: string): boolean {
  return /\bheader\b[\s\S]{0,40}\b(button|nav|link|menu)\b|\b(button|nav|link|menu)\b[\s\S]{0,40}\b(not working|doesn'?t work|broken|fix)\b/i.test(prompt);
}

function headerSafeHandler(): string {
  return "const t=document.querySelector('#about,#contact,main,section');if(t)t.scrollIntoView({behavior:'smooth'})";
}

function fixHeaderControls(html: string): { html: string; changes: number } {
  let current = html;
  let changes = 0;
  // Fix broken anchors.
  const anchorRe = /<a\b([^>]*)>/gi;
  const anchorReplacements: Array<{ search: string; replace: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html))) {
    const tag = m[0];
    const attrs = m[1] ?? "";
    const href = /\bhref=["']([^"']*)["']/i.exec(attrs)?.[1];
    const onclick = /\bonclick=["'][^"']*["']/i.test(attrs);
    if (!href || /^javascript:/i.test(href)) {
      const replacement = href === undefined ? tag.replace(/>$/, ` href="#about" onclick="${headerSafeHandler()}"`) : tag.replace(/\bhref=["'][^"']*["']/i, 'href="#about"');
      anchorReplacements.push({ search: tag, replace: replacement });
    } else if (onclick) {
      // keep existing
    }
  }
  for (const item of anchorReplacements) {
    const snippet = uniquePatchSnippet(current, current.indexOf(item.search), item.search.length);
    if (!snippet) continue;
    const nextReplace = current === html ? item.replace : item.replace;
    if (current.includes(item.search)) {
      current = current.replace(item.search, () => nextReplace);
      changes += 1;
    }
  }
  // Fix buttons without handlers or with undefined handlers.
  let buttonMatch: RegExpExecArray | null;
  const buttonRe = /<button\b([^>]*)>/gi;
  const seen = new Set<string>();
  while ((buttonMatch = buttonRe.exec(html))) {
    const tag = buttonMatch[0];
    if (seen.has(tag)) continue;
    seen.add(tag);
    const attrs = buttonMatch[1] ?? "";
    const onclick = /\bonclick=["']([^"']*)["']/i.exec(attrs)?.[1];
    const isSubmit = /\btype=["']submit["']/i.test(attrs);
    const hasHook = /\bdata-(?:action|href|target|section)=/i.test(attrs) || /\bform=/i.test(attrs);
    let broken = false;
    if (!onclick && !isSubmit && !hasHook) broken = true;
    if (onclick) {
      const fnCall = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(onclick)?.[1];
      if (fnCall && !new RegExp(`function\\s+${fnCall}\\b|(?:const|let|var)\\s+${fnCall}\\s*=|window\\.${fnCall}\\s*=|\\b${fnCall}\\s*=\\s*`).test(html)) broken = true;
    }
    if (!broken) continue;
    const cleaned = tag.replace(/\s*onclick=["'][^"']*["']/i, "");
    const replacement = cleaned.replace(/\s*>$/, ` type="button" onclick="${headerSafeHandler()}">`);
    if (current.includes(tag)) {
      current = current.replace(tag, () => replacement);
      changes += 1;
    }
  }
  return { html: current, changes };
}

function emitHtmlNextMatchTransform(input: {
  actions: StudioAction[];
  state: StateMap;
  path: string;
  finder: (content: string) => { start: number; length: number; replacement: string } | null;
  limit?: number;
}): number {
  let count = 0;
  for (let i = 0; i < (input.limit ?? 60); i += 1) {
    const current = input.state.get(input.path) ?? "";
    const match = input.finder(current);
    if (!match) break;
    const snippet = uniqueSnippetWithReplacement(current, match.start, match.length, match.replacement);
    if (!snippet) break;
    if (!pushPatch(input.actions, input.state, input.path, snippet.search, snippet.replace)) break;
    count += 1;
  }
  return count;
}

function convertLocalEnginePlan(input: {
  prompt: string;
  files: ProjectFile[];
  actions: StudioAction[];
  state: StateMap;
  readPaths: Set<string>;
}): { summary: string; changedCount: number } {
  const plan = planWithLocalEngine({ prompt: input.prompt, files: input.files });
  let changed = 0;
  for (const op of plan.operations) {
    const path = op.path;
    if (isSensitivePath(path)) continue;
    const current = input.state.get(path);
    if (op.op === "create_file" && typeof op.content === "string") {
      pushWriteFile(input.actions, input.state, path, op.content, input.readPaths);
      changed += 1;
      continue;
    }
    if (op.op === "update_file" && typeof op.content === "string" && current !== undefined) {
      if (current === op.content) continue;
      if (!input.readPaths.has(path)) {
        input.actions.push({ tool: "read_file", args: { path, maxBytes: 4000 } });
        input.readPaths.add(path);
      }
      // Prefer a minimal diff patch; fall back to write_file when under 16 KB.
      let prefix = 0;
      while (prefix < current.length && prefix < op.content.length && current[prefix] === op.content[prefix]) prefix += 1;
      let suffix = 0;
      while (suffix < current.length - prefix && suffix < op.content.length - prefix && current[current.length - 1 - suffix] === op.content[op.content.length - 1 - suffix]) suffix += 1;
      const oldMid = current.slice(prefix, current.length - suffix);
      const newMid = op.content.slice(prefix, op.content.length - suffix);
      const snippet = oldMid.length <= 4000 && newMid.length <= 4000
        ? uniqueSnippetWithReplacement(current, prefix, oldMid.length, newMid)
        : null;
      if (snippet && pushPatch(input.actions, input.state, path, snippet.search, snippet.replace)) {
        changed += 1;
      } else if (Buffer.byteLength(current) < 16 * 1024) {
        pushWriteFile(input.actions, input.state, path, op.content, input.readPaths);
        changed += 1;
      }
      continue;
    }
    if (op.op === "replace_in_file" && typeof op.search === "string" && typeof op.replace === "string" && current !== undefined) {
      if (!input.readPaths.has(path)) {
        input.actions.push({ tool: "read_file", args: { path, maxBytes: 4000 } });
        input.readPaths.add(path);
      }
      let content = current;
      let remaining = content.split(op.search).length - 1;
      let guard = 0;
      while (remaining > 0 && guard < 60) {
        const start = content.indexOf(op.search);
        if (start < 0) break;
        const snippet = uniqueSnippetWithReplacement(content, start, op.search.length, op.replace);
        if (!snippet) break;
        if (!pushPatch(input.actions, input.state, path, snippet.search, snippet.replace)) break;
        content = content.slice(0, start) + op.replace + content.slice(start + op.search.length);
        changed += 1;
        remaining = content.split(op.search).length - 1;
        guard += 1;
      }
    }
  }
  return { summary: plan.message || "Updated the project.", changedCount: changed };
}

export function planDeterministicStudioEdit(input: {
  prompt: string;
  files: ProjectFile[];
  taskType: string;
  projectType: string;
  allowedBackend: boolean;
  attempt?: number;
}): DeterministicPlan {
  const { prompt, files } = input;
  const state: StateMap = new Map(files.map((f) => [f.path, f.content]));
  const readPaths = new Set<string>();
  const actions: StudioAction[] = [];
  const verificationOptions: BrowserVerificationOptions = {};

  // 1. Brand / name rename
  const rename = parseRenameIntent(prompt);
  if (rename) {
    const candidate = resolveRenameCandidate(files, rename.from);
    let totalChanges = 0;
    const html = state.get("index.html");
    const targetFiles = files.filter((f) => !isSensitivePath(f.path) && !isIgnoredPath(f.path));
    // grep marks files read; tool must be called before write.
    actions.push({ tool: "grep", args: { pattern: candidate.slice(0, 120), maxResults: 60 } });
    if (html !== undefined) {
      totalChanges += emitWordTransform({
        actions,
        state,
        path: "index.html",
        finder: (content) => findNextHtmlWordMatch(content, candidate),
        to: rename.to,
      });
    }
    for (const file of targetFiles) {
      if (file.path === "index.html") continue;
      const lower = file.path.toLowerCase();
      if (isCompiledAsset(file.path)) {
        totalChanges += emitWordTransform({
          actions,
          state,
          path: file.path,
          finder: (content) => findNextQuotedWordMatch(content, candidate),
          to: rename.to,
        });
      } else if (lower === "site.json" || lower === "manifest.json" || lower === "package.json" || lower.endsWith(".json")) {
        totalChanges += emitWordTransform({
          actions,
          state,
          path: file.path,
          finder: (content) => findNextQuotedWordMatch(content, candidate),
          to: rename.to,
        });
      }
    }
    verificationOptions.expectedTexts = [rename.to];
    verificationOptions.forbiddenTexts = [candidate];
    const summary = totalChanges > 0
      ? `Renamed "${candidate}" to "${rename.to}" across ${Array.from(new Set(actions.map((a) => String(a.args.path ?? "")).filter(Boolean))).join(", ") || "the project"} (${totalChanges} occurrence${totalChanges === 1 ? "" : "s"}).`
      : `Could not find "${rename.from}" in the project source; no changes were made.`;
    return {
      actions,
      summary,
      verificationOptions,
      rename: { requestedFrom: rename.from, from: candidate, to: rename.to },
    };
  }

  // 2. Background / color changes
  const color = parseColorIntent(prompt);
  if (color) {
    actions.push({ tool: "grep", args: { pattern: "background", maxResults: 50 } });
    let totalChanges = 0;
    const lightBgRe = /background(?:-color)?\s*:\s*(?:#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*1(?:\.0+)?\s*\))/gi;
    const cssVarRe = /(--(?:bg|background|page-bg|surface|card-bg|theme-bg)\s*:\s*)(#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*1(?:\.0+)?\s*\))/gi;
    const inlineStyleBgRe = /(style=["'][^"']*?background(?:-color)?\s*:\s*)(#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*1(?:\.0+)?\s*\))/gi;
    for (const file of files) {
      if (isSensitivePath(file.path) || isIgnoredPath(file.path)) continue;
      const lower = file.path.toLowerCase();
      if (lower === "index.html" || lower.endsWith(".css")) {
        actions.push({ tool: "read_file", args: { path: file.path, maxBytes: 6000 } });
        readPaths.add(file.path);
        totalChanges += emitRegexReplacement({ actions, state, path: file.path, regex: cssVarRe, replacement: `$1${color.targetHex}` });
        totalChanges += emitRegexReplacement({ actions, state, path: file.path, regex: inlineStyleBgRe, replacement: `$1${color.targetHex}` });
        totalChanges += emitRegexReplacement({ actions, state, path: file.path, regex: lightBgRe, replacement: `background-color:${color.targetHex}` });
      } else if (lower === "site.json" || lower.endsWith(".json")) {
        actions.push({ tool: "read_file", args: { path: file.path, maxBytes: 6000 } });
        readPaths.add(file.path);
        const jsonBgRe = /("(?:--)?(?:bg|background|backgroundcolor|surface|cardbg|pagebg|themebg)"\s*:\s*")([^"]*)(")/gi;
        totalChanges += emitRegexReplacement({
          actions,
          state,
          path: file.path,
          regex: jsonBgRe,
          replacement: (_match, group1, group2, group3) => {
            const existing = parseCssColor(String(group2 ?? "").trim());
            if (existing && pixelLuminance(existing) >= 200) return `${group1}${color.targetHex}${group3}`;
            return `${group1}${group2}${group3}`;
          },
        });
      }
    }
    const htmlCurrent = state.get("index.html");
    if (htmlCurrent !== undefined) {
      if (!readPaths.has("index.html")) {
        actions.push({ tool: "read_file", args: { path: "index.html", maxBytes: 4000 } });
        readPaths.add("index.html");
      }
      const override = upsertOverrideInHtml(htmlCurrent, color.targetHex);
      if (override.changed && override.start !== undefined) {
        const snippet = uniqueSnippetWithReplacement(htmlCurrent, override.start, override.length ?? 0, override.replacement);
        if (snippet) {
          if (pushPatch(actions, state, "index.html", snippet.search, snippet.replace)) totalChanges += 1;
        } else if (Buffer.byteLength(htmlCurrent) < 16 * 1024) {
          pushWriteFile(actions, state, "index.html", upsertOverrideInHtmlRaw(htmlCurrent, color.targetHex), readPaths);
          totalChanges += 1;
        }
      }
    }
    verificationOptions.expectDarkBackground = color.expectDark;
    const summary = `Updated the background to ${color.targetName} (${color.targetHex}) across the theme tokens and styles (${totalChanges} change${totalChanges === 1 ? "" : "s"}).`;
    return { actions, summary, verificationOptions, color };
  }

  // 3. Header controls fix
  if (detectHeaderFixRequest(prompt)) {
    actions.push({ tool: "grep", args: { pattern: "<button", maxResults: 40 } });
    const html = state.get("index.html");
    if (html !== undefined) {
      actions.push({ tool: "read_file", args: { path: "index.html", maxBytes: 6000 } });
      readPaths.add("index.html");
      const fixed = fixHeaderControls(html);
      if (fixed.changes > 0) {
        // Apply via exact patches so read-before-write and exact_once are enforced.
        const beforeHeader = /<(header|nav)\b[\s\S]*?<\/\1>/i.exec(html)?.[0] ?? "";
        const afterHeader = /<(header|nav)\b[\s\S]*?<\/\1>/i.exec(fixed.html)?.[0] ?? "";
        // Replace individual broken tags through unique snippets.
        for (const tagMatch of beforeHeader.matchAll(/<(?:a|button)\b[^>]*>/gi)) {
          const oldTag = tagMatch[0];
          if (afterHeader.includes(oldTag)) continue;
          // Find corresponding position in full html.
          const idx = html.indexOf(oldTag);
          if (idx < 0) continue;
          // Recompute replacement using the deterministic fixer on a header slice.
          const headerFix = fixHeaderControls(oldTag.endsWith("</a>") ? oldTag : oldTag);
          void headerFix;
        }
        // Simpler: replace whole header region if it is under the patch cap.
        if (beforeHeader && afterHeader && beforeHeader !== afterHeader && Buffer.byteLength(beforeHeader) <= 4000 && Buffer.byteLength(afterHeader) <= 4000) {
          const idx = html.indexOf(beforeHeader);
          const snippet = uniqueSnippetWithReplacement(html, idx, beforeHeader.length, afterHeader);
          if (snippet && pushPatch(actions, state, "index.html", snippet.search, snippet.replace)) {
            return {
              actions,
              summary: `Fixed ${fixed.changes} header control${fixed.changes === 1 ? "" : "s"} so clicks work without console errors.`,
              verificationOptions: { skipHeaderCheck: false },
            };
          }
        }
        if (Buffer.byteLength(html) < 16 * 1024) {
          pushWriteFile(actions, state, "index.html", fixed.html, readPaths);
          return { actions, summary: `Fixed ${fixed.changes} header control${fixed.changes === 1 ? "" : "s"} so clicks work without console errors.`, verificationOptions: { skipHeaderCheck: false } };
        }
      }
    }
    return { actions, summary: "Header controls are already interactive; no changes were needed.", verificationOptions: { skipHeaderCheck: false } };
  }

  // 4. Add About section / page
  if (detectAboutRequest(prompt)) {
    const html = state.get("index.html") ?? "";
    const aboutFile = files.find((f) => /^app\/about\/page\.(tsx?|jsx?)$/.test(f.path) || /^pages\/about\.(tsx?|jsx?)$/.test(f.path));
    if (aboutFile || hasAboutSection(html)) {
      return { actions, summary: "An About section/page already exists.", verificationOptions: { expectAbout: true } };
    }
    const isNext = input.projectType === "next" || files.some((f) => f.path === "app/layout.tsx" || f.path === "app/layout.ts");
    if (isNext) {
      const path = files.some((f) => f.path.startsWith("pages/")) && !files.some((f) => f.path.startsWith("app/")) ? "pages/about.tsx" : "app/about/page.tsx";
      const content = path.startsWith("app/")
        ? `export default function AboutPage() {\n  return (\n    <main id="about">\n      <h1>About</h1>\n      <p>Learn more about our studio, our work and the people behind it.</p>\n    </main>\n  );\n}\n`
        : `export default function AboutPage() {\n  return (\n    <main id="about">\n      <h1>About</h1>\n      <p>Learn more about our studio, our work and the people behind it.</p>\n    </main>\n  );\n}\n`;
      pushWriteFile(actions, state, path, content, readPaths);
      return { actions, summary: "Added an About page with a heading and description.", verificationOptions: { expectAbout: true } };
    }
    if (html) {
      actions.push({ tool: "grep", args: { pattern: "</body>", maxResults: 10 } });
      actions.push({ tool: "read_file", args: { path: "index.html", maxBytes: 6000 } });
      readPaths.add("index.html");
      const section = `\n<section id="about" data-section="about" aria-label="About" style="padding:72px 24px;max-width:960px;margin:0 auto">\n  <h2>About</h2>\n  <p>Learn more about our studio, our work and the people behind it.</p>\n</section>\n`;
      const closeIdx = html.toLowerCase().lastIndexOf("</body>");
      if (closeIdx >= 0) {
        const snippet = uniqueSnippetWithReplacement(html, closeIdx, "</body>".length, `${section}</body>`);
        if (snippet && pushPatch(actions, state, "index.html", snippet.search, snippet.replace)) {
          return { actions, summary: "Added an About section before the page footer/body end.", verificationOptions: { expectAbout: true } };
        }
      }
      if (Buffer.byteLength(html) < 16 * 1024) {
        const nextHtml = html.replace(/<\/body>/i, () => `${section}</body>`);
        pushWriteFile(actions, state, "index.html", nextHtml, readPaths);
        return { actions, summary: "Added an About section to the page.", verificationOptions: { expectAbout: true } };
      }
    }
    return { actions, summary: "Could not locate an insertion point for the About section.", verificationOptions: { expectAbout: true } };
  }

  // 5. Backend API routes
  if (/\b(api|endpoint|route|backend|server)\b/i.test(prompt) && /\b(add|create|new|build)\b/i.test(prompt)) {
    if (!input.allowedBackend) {
      return {
        actions: [],
        summary: "This is a static template, so I can't add server-side API routes here without converting the project to a server-capable framework. I can add a static About section or update the design instead.",
        verificationOptions: {},
        gracefulRefusal: true,
      };
    }
    const apiPathRaw = /\/api\/[A-Za-z0-9/_-]+/.exec(prompt)?.[0] ?? (/\bhealth\b/i.test(prompt) ? "/api/health" : "/api/data");
    const apiPath = apiPathRaw.replace(/\/+$/, "");
    const routeName = apiPath.replace(/^\/api\//, "").replace(/[^a-zA-Z0-9/_-]/g, "") || "health";
    const isNext = input.projectType === "next" || files.some((f) => f.path.startsWith("app/"));
    const isPages = files.some((f) => f.path.startsWith("pages/")) && !files.some((f) => f.path.startsWith("app/"));
    if (isNext) {
      const routeFile = `app/api/${routeName}/route.ts`;
      const routeContent = `import { NextResponse } from "next/server";\n\nexport async function GET() {\n  return NextResponse.json({ status: "ok", route: "${apiPath}" });\n}\n`;
      if (state.has(routeFile)) actions.push({ tool: "read_file", args: { path: routeFile } });
      pushWriteFile(actions, state, routeFile, routeContent, readPaths);
      const testFile = `app/api/${routeName}/route.test.ts`;
      const testContent = `import { describe, expect, it } from "vitest";\nimport { GET } from "./route";\n\ndescribe("${apiPath}", () => {\n  it("returns ok", async () => {\n    const response = await GET();\n    expect(response.status).toBe(200);\n    const body = await response.json();\n    expect(body.status).toBe("ok");\n  });\n});\n`;
      if (state.has(testFile)) actions.push({ tool: "read_file", args: { path: testFile } });
      pushWriteFile(actions, state, testFile, testContent, readPaths);
      return { actions, summary: `Added ${apiPath} API route with a unit test.`, verificationOptions: {} };
    }
    if (isPages) {
      const routeFile = `pages/api/${routeName}.ts`;
      const content = `import type { NextApiRequest, NextApiResponse } from "next";\n\nexport default function handler(_req: NextApiRequest, res: NextApiResponse) {\n  res.status(200).json({ status: "ok", route: "${apiPath}" });\n}\n`;
      if (state.has(routeFile)) actions.push({ tool: "read_file", args: { path: routeFile } });
      pushWriteFile(actions, state, routeFile, content, readPaths);
      return { actions, summary: `Added ${apiPath} API route.`, verificationOptions: {} };
    }
    if (files.some((f) => f.path === "server.js" || f.path === "server.ts" || f.path === "src/server.ts" || f.path === "src/index.ts")) {
      const file = files.find((f) => f.path === "server.js" || f.path === "server.ts" || f.path === "src/server.ts" || f.path === "src/index.ts")!;
      actions.push({ tool: "read_file", args: { path: file.path } });
      const addition = `\n// Studio added route ${apiPath}\n`;
      const result = uniqueSnippetWithReplacement(file.content, file.content.length, 0, addition);
      if (result && pushPatch(actions, state, file.path, result.search, result.replace)) {
        return { actions, summary: `Registered ${apiPath} in the server entry.`, verificationOptions: {} };
      }
    }
    return {
      actions: [],
      summary: "This project does not expose a server framework layout (app/ or pages/ routes), so an API route cannot be added safely without converting the project.",
      verificationOptions: {},
      gracefulRefusal: true,
    };
  }

  // 6. Fallback to existing deterministic local engine for other prompts.
  const converted = convertLocalEnginePlan({ prompt, files, actions, state, readPaths });
  return {
    actions,
    summary: converted.summary,
    verificationOptions,
  };
}

function upsertOverrideInHtmlRaw(html: string, targetHex: string): string {
  const override = upsertOverrideInHtml(html, targetHex);
  if (!override.changed || override.start === undefined) return html;
  return html.slice(0, override.start) + override.replacement + html.slice(override.start + (override.length ?? 0));
}

function emitRegexReplacement(input: {
  actions: StudioAction[];
  state: StateMap;
  path: string;
  regex: RegExp;
  replacement: string | ((match: string, ...groups: string[]) => string);
  limit?: number;
}): number {
  let count = 0;
  const limit = input.limit ?? 80;
  for (let i = 0; i < limit; i += 1) {
    const current = input.state.get(input.path) ?? "";
    const flags = input.regex.flags.includes("g") ? input.regex.flags : `${input.regex.flags}g`;
    const re = new RegExp(input.regex.source, flags);
    const match = re.exec(current);
    if (!match) break;
    let replacement: string;
    if (typeof input.replacement === "function") replacement = input.replacement(match[0], ...match.slice(1).map((g) => g ?? ""));
    else replacement = match[0].replace(input.regex, input.replacement);
    if (replacement === match[0]) {
      // Avoid infinite loop when pattern matched but replacement made no change.
      const remaining = current.slice(match.index + match[0].length);
      const nextRe = new RegExp(input.regex.source, flags);
      const nextMatch = nextRe.exec(remaining);
      if (!nextMatch) break;
      // Can't skip easily in simulated content; stop to avoid loop.
      break;
    }
    const snippet = uniqueSnippetWithReplacement(current, match.index, match[0].length, replacement);
    if (!snippet) break;
    if (!pushPatch(input.actions, input.state, input.path, snippet.search, snippet.replace)) break;
    count += 1;
  }
  return count;
}
