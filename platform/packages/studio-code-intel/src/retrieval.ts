import { validateProjectPath } from "@getlayers/shared";
import { isSensitivePath, type ProjectFile } from "./source-vs-compiled";
import { extractFileSymbols, type FileSymbols } from "./repo-map";

export interface GrepMatch {
  path: string;
  line: number;
  column: number;
  match: string;
  preview: string;
}

export interface GrepResult {
  pattern: string;
  matches: GrepMatch[];
  total: number;
  truncated: boolean;
  filesMatched: string[];
}

const MAX_SEARCH_PATTERN_LENGTH = 120;

function regexEscapeChar(char: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
}

function normalizeGlob(glob?: string): RegExp | null {
  if (!glob) return null;
  const raw = String(glob).trim().replace(/\\/g, "/");
  if (!raw) return null;
  if (raw.length > MAX_SEARCH_PATTERN_LENGTH) throw new Error(`Glob pattern must be ${MAX_SEARCH_PATTERN_LENGTH} characters or fewer.`);
  // Collapse consecutive stars into a single `**` token and build a linear,
  // fully escaped regex. No raw input ever reaches RegExp compilation.
  let regexSource = "^";
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i]!;
    if (char === "*") {
      let j = i + 1;
      while (j < raw.length && raw[j] === "*") j += 1;
      if (j - i >= 2) {
        if (raw[j] === "/") {
          regexSource += "(?:.*/)?";
          i = j;
        } else {
          regexSource += ".*";
          i = j - 1;
        }
      } else {
        regexSource += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      regexSource += "[^/]";
      continue;
    }
    regexSource += regexEscapeChar(char);
  }
  regexSource += "$";
  return new RegExp(regexSource, "i");
}

function normalizeSearchPattern(pattern: string): string {
  const raw = String(pattern ?? "").trim();
  if (!raw) throw new Error("Search pattern is required.");
  if (raw.length > MAX_SEARCH_PATTERN_LENGTH) {
    throw new Error(`Search pattern must be ${MAX_SEARCH_PATTERN_LENGTH} characters or fewer.`);
  }
  return raw;
}

/**
 * Literal substring search. Patterns are never compiled as regular expressions
 * (prevents ReDoS and accidental regex semantics from model/user input).
 */
export function grepProjectFiles(
  files: ProjectFile[],
  input: { pattern: string; glob?: string | undefined; maxResults?: number | undefined; caseSensitive?: boolean | undefined },
): GrepResult {
  const rawPattern = normalizeSearchPattern(input.pattern);
  const requestedMax = Number(input.maxResults);
  const maxResults = Number.isFinite(requestedMax) ? Math.max(1, Math.min(500, Math.trunc(requestedMax))) : 50;
  const globRe = normalizeGlob(input.glob);
  const raw = String(input.pattern ?? "").trim();
  const needle = input.caseSensitive ? raw : raw.toLowerCase();
  const matches: GrepMatch[] = [];
  const filesMatched = new Set<string>();
  let total = 0;
  for (const file of files) {
    if (isSensitivePath(file.path)) continue;
    if (globRe && !globRe.test(file.path)) continue;
    const lines = file.content.split(/\r?\n/);
    let fileHit = false;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      const haystack = input.caseSensitive ? line : line.toLowerCase();
      let searchFrom = 0;
      while (needle.length > 0) {
        const found = haystack.indexOf(needle, searchFrom);
        if (found < 0) break;
        total += 1;
        fileHit = true;
        if (matches.length < maxResults) {
          matches.push({
            path: file.path,
            line: index + 1,
            column: found + 1,
            match: line.slice(found, found + needle.length),
            preview: line.trim().slice(0, 240),
          });
          filesMatched.add(file.path);
        }
        searchFrom = found + Math.max(1, needle.length);
      }
    }
    if (fileHit && matches.length >= maxResults) {
      // Stop once the result cap is reached to bound work on huge projects.
      break;
    }
  }
  return { pattern: rawPattern, matches, total, truncated: total > matches.length, filesMatched: Array.from(filesMatched) };
}

export interface FileReadResult {
  path: string;
  content: string;
  numbered: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  bytes: number;
}

export function readProjectFile(
  files: ProjectFile[],
  pathInput: string,
  options: { startLine?: number | undefined; endLine?: number | undefined; maxBytes?: number | undefined } = {},
): FileReadResult {
  if (isSensitivePath(pathInput)) {
    throw new Error(`Reading ${String(pathInput ?? "").trim()} is denied by the secret file policy.`);
  }
  const path = validateProjectPath(pathInput);
  if (isSensitivePath(path)) {
    throw new Error(`Reading ${path} is denied by the secret file policy.`);
  }
  const file = files.find((f) => f.path === path);
  if (!file) throw new Error(`File not found: ${path}. Use list_files to see available paths.`);
  const allLines = file.content.split(/\r?\n/);
  const requestedMaxBytes = options.maxBytes;
  const maxBytes = typeof requestedMaxBytes === "number" && Number.isFinite(requestedMaxBytes)
    ? Math.max(256, Math.min(250_000, Math.trunc(requestedMaxBytes)))
    : 64_000;
  const requestedStart = options.startLine;
  const safeStart = typeof requestedStart === "number" && Number.isFinite(requestedStart) ? Math.trunc(requestedStart) : 1;
  const startLine = Math.max(1, Math.min(allLines.length, safeStart));
  const requestedEndRaw = options.endLine;
  const requestedEnd = typeof requestedEndRaw === "number" && Number.isFinite(requestedEndRaw) && Math.trunc(requestedEndRaw) >= startLine
    ? Math.min(allLines.length, Math.trunc(requestedEndRaw))
    : allLines.length;
  const selected: Array<{ number: number; line: string }> = [];
  let bytes = 0;
  let endLine = startLine - 1;
  let truncated = false;
  for (let index = startLine - 1; index < Math.min(allLines.length, requestedEnd); index += 1) {
    const line = allLines[index] ?? "";
    if (bytes + line.length > maxBytes) {
      truncated = true;
      break;
    }
    bytes += line.length + 1;
    selected.push({ number: index + 1, line });
    endLine = index + 1;
  }
  if (endLine < Math.min(allLines.length, requestedEnd)) truncated = true;
  const content = selected.map((entry) => entry.line).join("\n");
  const numbered = selected.map((entry) => `${entry.number}: ${entry.line}`).join("\n");
  return { path, content, numbered, startLine, endLine: Math.max(endLine, startLine), totalLines: allLines.length, truncated, bytes: content.length };
}

export function listProjectFiles(files: ProjectFile[], options: { path?: string | undefined; maxDepth?: number | undefined } = {}) {
  const base = options.path ? validateProjectPath(options.path).replace(/\/+$/, "") : "";
  const maxDepth = Math.max(1, Math.min(20, options.maxDepth ?? 8));
  return files
    .filter((file) => !isSensitivePath(file.path))
    .filter((file) => (base ? file.path === base || file.path.startsWith(`${base}/`) : true))
    .map((file) => {
      const relative = base && file.path.startsWith(`${base}/`) ? file.path.slice(base.length + 1) : file.path;
      return { path: file.path, bytes: file.content.length, depth: relative.split("/").length, extension: file.path.includes(".") ? file.path.split(".").pop()!.toLowerCase() : "" };
    })
    .filter((entry) => entry.depth <= maxDepth + (base ? 0 : 0))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function fileOutline(files: ProjectFile[], pathInput: string): { path: string; symbols: FileSymbols; lineCount: number; bytes: number } {
  if (isSensitivePath(pathInput)) throw new Error(`Reading ${String(pathInput ?? "").trim()} is denied by the secret file policy.`);
  const path = validateProjectPath(pathInput);
  if (isSensitivePath(path)) throw new Error(`Reading ${path} is denied by the secret file policy.`);
  const file = files.find((f) => f.path === path);
  if (!file) throw new Error(`File not found: ${path}.`);
  return { path, symbols: extractFileSymbols(file), lineCount: file.content.split(/\r?\n/).length, bytes: file.content.length };
}

export function extractPromptKeywords(prompt: string): string[] {
  const lower = prompt.toLowerCase();
  const words = new Set<string>();
  for (const token of lower.replace(/[^a-z0-9_#.-]+/g, " ").split(/\s+/)) {
    if (token.length >= 3 && !["the", "and", "for", "with", "into", "this", "that", "make", "change", "changes", "from", "add", "page", "please", "working", "name"].includes(token)) {
      words.add(token);
    }
  }
  if (/\bwhite\b/.test(lower)) ["#fff", "#ffffff", "white", "background", "--bg"].forEach((t) => words.add(t));
  if (/\bblack\b/.test(lower)) ["#000", "#000000", "black"].forEach((t) => words.add(t));
  if (/\bbackground\b|\bcolour\b|\bcolor\b/.test(lower)) ["background", "--bg", "body"].forEach((t) => words.add(t));
  if (/\bbutton\b|\bheader\b|\bnav\b/.test(lower)) ["button", "header", "nav", "onclick", "href"].forEach((t) => words.add(t));
  if (/\babout\b/.test(lower)) ["about", "data-section"].forEach((t) => words.add(t));
  // Brand rename: include source and target words (e.g. "name of foma to other abhibhi").
  const rename = /(?:name\s+of|rename|change)\s+["']?([A-Za-z0-9][A-Za-z0-9 ._-]{1,40}?)["']?\s+(?:to|into|with|as)\s+(?:other\s+|another\s+|new\s+|the\s+)?["']?([A-Za-z0-9][A-Za-z0-9 ._-]{1,50}?)["']?(?=$|[.!?,;])/i.exec(prompt);
  if (rename) {
    for (const part of [rename[1], rename[2]]) {
      if (part) part.trim().split(/\s+/).forEach((w) => w.length >= 2 && words.add(w.toLowerCase()));
    }
  }
  return Array.from(words).slice(0, 24);
}

export interface RetrievalResult {
  terms: string[];
  matches: GrepMatch[];
  rankedPaths: Array<{ path: string; score: number; reasons: string[] }>;
}

export function retrieveForPrompt(files: ProjectFile[], prompt: string): RetrievalResult {
  const terms = extractPromptKeywords(prompt);
  const allMatches: GrepMatch[] = [];
  const scores = new Map<string, { score: number; reasons: Set<string> }>();
  const bump = (path: string, points: number, reason: string) => {
    const entry = scores.get(path) ?? { score: 0, reasons: new Set<string>() };
    entry.score += points;
    entry.reasons.add(reason);
    scores.set(path, entry);
  };
  for (const file of files) {
    if (isSensitivePath(file.path)) continue;
    if (["index.html", "site.json", "package.json"].includes(file.path)) bump(file.path, 3, "entry");
    if (/\.(css|scss)$/i.test(file.path)) bump(file.path, 1, "style");
    if (/^assets\/js\/.*\.mjs$/i.test(file.path)) bump(file.path, 0.5, "compiled");
  }
  for (const term of terms) {
    if (term.length < 2) continue;
    let result: GrepResult;
    try {
      result = grepProjectFiles(files, { pattern: term, maxResults: 40 });
    } catch {
      continue;
    }
    if (result.total === 0 && term.length >= 3) {
      // Fuzzy typo tolerance for rename terms (e.g. "foma" -> "forma").
      const words = new Set<string>();
      for (const file of files) {
        if (isSensitivePath(file.path)) continue;
        for (const m of file.content.slice(0, 60_000).matchAll(/\b[A-Za-z][A-Za-z0-9]{2,24}\b/g)) {
          const word = m[0].toLowerCase();
          if (Math.abs(word.length - term.length) <= 1 && word[0] === term[0]) words.add(word);
          if (words.size >= 400) break;
        }
        if (words.size >= 400) break;
      }
      let best: string | null = null;
      for (const word of words) {
        let diff = 0;
        if (word.length === term.length) {
          for (let i = 0; i < word.length; i += 1) if (word[i] !== term[i]) diff += 1;
        } else {
          // allow one insertion/deletion: approximate via subsequence check
          let i = 0;
          let j = 0;
          while (i < word.length && j < term.length) {
            if (word[i] === term[j]) {
              i += 1;
              j += 1;
            } else {
              diff += 1;
              if (word.length > term.length) i += 1;
              else j += 1;
            }
          }
          diff += (word.length - i) + (term.length - j);
        }
        if (diff <= 1) {
          best = word;
          break;
        }
      }
      if (best) {
        try {
          result = grepProjectFiles(files, { pattern: best, maxResults: 40 });
          if (result.total > 0) allMatches.push(...result.matches);
        } catch {
          // ignore fuzzy failure
        }
      }
    } else {
      allMatches.push(...result.matches);
    }
    for (const match of result.matches) bump(match.path, 2, `match:${term}`);
    if (result.total === 0) {
      // Also bump entry/style files so context always has grounding sources for visual requests.
      for (const file of files) if (["index.html", "site.json"].includes(file.path)) bump(file.path, 0.2, `fallback:${term}`);
    }
  }
  const rankedPaths = Array.from(scores.entries())
    .map(([path, entry]) => ({ path, score: Math.round(entry.score * 100) / 100, reasons: Array.from(entry.reasons) }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return { terms, matches: allMatches.slice(0, 80), rankedPaths };
}
