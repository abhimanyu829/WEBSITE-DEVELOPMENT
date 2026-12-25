import { excludeSensitiveFiles, labelUntrusted, redactSecrets } from "@getlayers/context-security";

export interface ContextFile {
  path: string;
  content: string;
}

export interface ResolvedContextFile {
  path: string;
  content: string;
  originalBytes: number;
  redactions: number;
  truncated: boolean;
}

export interface ContextResolution {
  files: ResolvedContextFile[];
  excluded: string[];
  totalBytes: number;
  redactions: number;
  untrustedPromptBlock: string;
  contextText: string;
  labels: Record<string, "untrusted">;
}

function tokens(input: string): Set<string> {
  return new Set(
    input
      .toLowerCase()
      .replace(/[^a-z0-9\s._/-]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length >= 3 && !["the", "and", "for", "with", "add", "create", "update", "make", "this", "that", "from", "into", "page", "using"].includes(word)),
  );
}

function scoreFile(file: ContextFile, promptTokens: Set<string>): number {
  const path = file.path.toLowerCase();
  const haystack = `${path}\n${file.content.slice(0, 4000).toLowerCase()}`;
  let score = 0;
  for (const token of promptTokens) if (haystack.includes(token)) score += 1;
  if (path === "index.html" || path === "package.json" || path.endsWith("schema.prisma") || path.includes("/api/")) score += 2;
  if (path.match(/\.(tsx|ts|jsx|js|html|css|json|prisma|sql|py|go)$/)) score += 1;
  return score;
}

/**
 * Project Context Resolver (Phase 25): selects the minimal authorized file subset for a task,
 * excludes secrets/.env, redacts credentials, labels untrusted content and enforces a byte budget.
 * Never returns the whole repository by default.
 */
export function resolveProjectContext(input: { files: ContextFile[]; prompt: string; maxFiles?: number; maxBytes?: number; preferredPaths?: string[] }): ContextResolution {
  const maxFiles = Math.max(1, Math.min(40, input.maxFiles ?? 12));
  const maxBytes = Math.max(1024, Math.min(500_000, input.maxBytes ?? 120_000));
  const { allowed, excluded } = excludeSensitiveFiles(input.files);
  const promptTokens = tokens(input.prompt);
  const preferred = new Set((input.preferredPaths ?? []).map((p) => p.replace(/\\/g, "/")));
  const ranked = allowed
    .map((file) => ({ file, score: scoreFile(file, promptTokens) + (preferred.has(file.path) ? 5 : 0) }))
    .sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
  const chosen: ContextFile[] = [];
  // Always include entry files if present and allowed.
  for (const required of ["package.json", "index.html"]) {
    const entry = allowed.find((f) => f.path === required);
    if (entry && !chosen.some((f) => f.path === entry.path)) chosen.push(entry);
  }
  for (const item of ranked) {
    if (chosen.length >= maxFiles) break;
    if (!chosen.some((f) => f.path === item.file.path)) chosen.push(item.file);
  }
  let totalBytes = 0;
  let totalRedactions = 0;
  const files: ResolvedContextFile[] = [];
  for (const file of chosen) {
    const remaining = maxBytes - totalBytes;
    if (remaining <= 0) break;
    const raw = file.content;
    const redacted = redactSecrets(raw);
    const clipped = redacted.text.slice(0, remaining);
    totalBytes += clipped.length;
    totalRedactions += redacted.redactions;
    files.push({ path: file.path, content: clipped, originalBytes: raw.length, redactions: redacted.redactions, truncated: clipped.length < redacted.text.length });
  }
  const contextText = files
    .map((file) => labelUntrusted(file.path, file.content, 48_000))
    .join("\n\n")
    .slice(0, maxBytes);
  return {
    files,
    excluded,
    totalBytes,
    redactions: totalRedactions,
    untrustedPromptBlock: labelUntrusted("USER_REQUEST", input.prompt, 8000),
    contextText,
    labels: Object.fromEntries(files.map((file) => [file.path, "untrusted" as const])),
  };
}

/** Framework-aware command validation: a tool/command invalid for the manifest returns INVALID_FOR_FRAMEWORK. */
export interface BuildManifestSummary {
  languages: string[];
  frontendFramework: string | null;
  backendFramework: string | null;
  packageManager: string | null;
  orm: string | null;
  testFramework: string | null;
  hasDatabase: boolean;
}

export function validateCommandForFramework(input: { manifest: BuildManifestSummary; executable: string; args?: string[] }): { valid: boolean; reason: string } {
  const exe = input.executable.toLowerCase();
  const args = (input.args ?? []).join(" ").toLowerCase();
  const isNodeProject = Boolean(input.manifest.packageManager && ["npm", "pnpm", "yarn", "bun", "npx"].includes(input.manifest.packageManager.toLowerCase())) || input.manifest.languages.some((lang) => ["typescript", "javascript"].includes(lang.toLowerCase()));
  const isPythonProject = input.manifest.languages.some((lang) => lang.toLowerCase() === "python");
  const isGoProject = input.manifest.languages.some((lang) => lang.toLowerCase() === "go");
  if (["npm", "pnpm", "yarn", "npx", "node", "next", "vite", "vitest", "jest", "tsc", "eslint", "prettier"].includes(exe) && !isNodeProject) {
    return { valid: false, reason: "Node.js command is invalid for a project that is not a Node/JS/TS project." };
  }
  if (["python", "python3", "pip", "pytest", "uvicorn"].includes(exe) && !isPythonProject) {
    return { valid: false, reason: "Python command is invalid for a project that is not a Python project." };
  }
  if (["go", "cargo"].includes(exe)) {
    if (exe === "go" && !isGoProject) return { valid: false, reason: "Go command is invalid for a non-Go project." };
    if (exe === "cargo" && !input.manifest.languages.some((l) => l.toLowerCase() === "rust")) return { valid: false, reason: "Cargo command is invalid for a non-Rust project." };
  }
  if (/migrate|migration/.test(args) || exe === "prisma" || exe === "drizzle-kit" || exe === "alembic") {
    if (!input.manifest.orm && !input.manifest.hasDatabase) return { valid: false, reason: "Migration command requires a database/ORM in the project manifest." };
  }
  return { valid: true, reason: "Command is valid for the detected framework." };
}
