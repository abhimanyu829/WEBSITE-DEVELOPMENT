import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { unzipSync } from "fflate";
import { AppError, validateProjectPath } from "@getlayers/shared";
import { rawEnv } from "@getlayers/shared/env";

const execFileAsync = promisify(execFile);

export const ARCHIVE_LIMITS = {
  maxZipBytes: 5 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 15 * 1024 * 1024,
  maxFiles: 80,
};

export interface IngestedTemplate {
  files: { path: string; content: string }[];
  indexHtml: string;
  source: "zip" | "git";
}

/** Rejects zip-slip, absolute paths, hidden files, symlinks and oversized entries. */
export function validateArchiveEntry(input: { path: string; size: number; unixMode?: number | undefined }): string {
  if (!input.path || input.path.endsWith("/")) throw new AppError("VALIDATION_ERROR", "Archive contains an empty or directory entry.", 400);
  if (input.path.includes("\\") || input.path.includes("\0") || /[\u0000-\u001f\u007f]/.test(input.path)) {
    throw new AppError("VALIDATION_ERROR", "Archive entry contains unsafe characters.", 400);
  }
  if (input.path.startsWith("/") || /^[a-zA-Z]:/.test(input.path)) throw new AppError("VALIDATION_ERROR", "Archive contains an absolute path.", 400);
  if (input.unixMode !== undefined && (input.unixMode & 0o170000) === 0o120000) {
    throw new AppError("VALIDATION_ERROR", `Archive entry "${input.path}" is a symlink, which is not allowed.`, 400);
  }
  if (input.size > ARCHIVE_LIMITS.maxFileBytes) throw new AppError("VALIDATION_ERROR", `Archive entry "${input.path}" exceeds the 2 MB per-file limit.`, 400);
  return validateProjectPath(input.path);
}

/** Scans the ZIP central directory for Unix symlink entries (external attributes). */
export function findSymlinkEntries(bytes: Uint8Array): string[] {
  const found: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory (EOCD) to read the central directory safely.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_582); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new AppError("VALIDATION_ERROR", "ZIP archive is missing a valid central directory.", 400);
  const totalEntries = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  let scanned = 0;
  let totalUncompressed = 0;
  while (offset + 46 <= bytes.length && scanned < totalEntries) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new AppError("VALIDATION_ERROR", "ZIP archive central directory is malformed.", 400);
    const madeBy = view.getUint16(offset + 4, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const externalAttrs = view.getUint32(offset + 38, true);
    if (offset + 46 + nameLen > bytes.length) throw new AppError("VALIDATION_ERROR", "ZIP archive entry name is truncated.", 400);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    if (!name.endsWith("/") && uncompressedSize > ARCHIVE_LIMITS.maxFileBytes) {
      throw new AppError("VALIDATION_ERROR", `Archive entry "${name}" exceeds the 2 MB per-file limit.`, 400);
    }
    if (!name.endsWith("/")) {
      scanned += 1;
      totalUncompressed += uncompressedSize;
      if (scanned > ARCHIVE_LIMITS.maxFiles) throw new AppError("VALIDATION_ERROR", `Archive contains more than ${ARCHIVE_LIMITS.maxFiles} files.`, 400);
      if (totalUncompressed > ARCHIVE_LIMITS.maxTotalBytes) throw new AppError("VALIDATION_ERROR", "Archive expands beyond the 15 MB uncompressed limit.", 400);
    }
    const platform = madeBy >> 8;
    const unixMode = externalAttrs >>> 16;
    if (platform === 3 && (unixMode & 0o170000) === 0o120000) found.push(name);
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return found;
}

const ALLOWED_STATIC_BINARY_RE = /\.(woff2?|ttf|otf|eot|png|jpe?g|webp|gif|avif|ico|mp4|webm|mp3|wav|ogg)$/i;

function isAllowedStaticBinary(path: string): boolean {
  return ALLOWED_STATIC_BINARY_RE.test(path);
}

function binaryMimeForPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".avif")) return "image/avif";
  if (lower.endsWith(".ico")) return "image/x-icon";
  if (lower.endsWith(".woff2")) return "font/woff2";
  if (lower.endsWith(".woff")) return "font/woff";
  if (lower.endsWith(".ttf")) return "font/ttf";
  if (lower.endsWith(".otf")) return "font/otf";
  if (lower.endsWith(".eot")) return "application/vnd.ms-fontobject";
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  return "application/octet-stream";
}

function binaryAsDataUri(path: string, content: Uint8Array): string {
  return `data:${binaryMimeForPath(path)};base64,${Buffer.from(content).toString("base64")}`;
}

function assertTextFile(path: string, content: Uint8Array): string {
  if (content.includes(0)) throw new AppError("VALIDATION_ERROR", `Binary file "${path}" is not supported in templates. Inline images as data URIs instead.`, 400);
  return new TextDecoder("utf-8", { fatal: false }).decode(content);
}

function finishFiles(files: { path: string; content: string }[], source: "zip" | "git"): IngestedTemplate {
  let normalized = files;
  let index = normalized.find((file) => file.path === "index.html");
  // Handle single-wrapper folder archives (e.g. "forma-3/index.html") cleanly.
  if (!index && normalized.length > 0) {
    const firstSegments = new Set(normalized.map((file) => file.path.split("/")[0]).filter(Boolean));
    if (firstSegments.size === 1) {
      const prefix = `${[...firstSegments][0]}/`;
      if (normalized.every((file) => file.path.startsWith(prefix))) {
        const unwrapped = normalized.map((file) => ({ path: file.path.slice(prefix.length), content: file.content }));
        const unwrappedIndex = unwrapped.find((file) => file.path === "index.html");
        if (unwrappedIndex) {
          normalized = unwrapped;
          index = unwrappedIndex;
        }
      }
    }
  }
  if (!index) throw new AppError("VALIDATION_ERROR", "Template archive must contain index.html at its root (or inside the selected folder).", 422);
  const pkg = normalized.find((file) => file.path === "package.json");
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.content) as { name?: unknown };
      if (!parsed || typeof parsed !== "object" || typeof parsed.name !== "string") throw new Error("package.json needs a name");
    } catch (error) {
      throw new AppError("VALIDATION_ERROR", `Invalid package.json in template: ${error instanceof Error ? error.message : "parse error"}`, 422);
    }
  }
  return { files: normalized, indexHtml: index.content, source };
}

/**
 * Safely ingests a base64 ZIP archive. Enforces compressed size, uncompressed
 * total, per-file limit, file count, symlink rejection and path validation.
 */
export function extractZipTemplate(base64: string): IngestedTemplate {
  if (!base64 || typeof base64 !== "string") throw new AppError("VALIDATION_ERROR", "ZIP upload is empty.", 400);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(Buffer.from(base64, "base64"));
  } catch {
    throw new AppError("VALIDATION_ERROR", "ZIP upload is not valid base64.", 400);
  }
  if (bytes.byteLength === 0) throw new AppError("VALIDATION_ERROR", "ZIP upload is empty.", 400);
  if (bytes.byteLength > ARCHIVE_LIMITS.maxZipBytes) throw new AppError("VALIDATION_ERROR", "ZIP archive exceeds the 5 MB compressed limit.", 413);
  const symlinks = findSymlinkEntries(bytes);
  if (symlinks.length > 0) throw new AppError("VALIDATION_ERROR", `Archive contains symlink entries (${symlinks.slice(0, 3).join(", ")}), which are rejected.`, 400);

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Could not read ZIP archive. Upload a standard .zip file.", 400);
  }
  const files: { path: string; content: string }[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const [rawPath, content] of Object.entries(unzipped)) {
    if (rawPath.endsWith("/")) continue;
    if (files.length >= ARCHIVE_LIMITS.maxFiles) throw new AppError("VALIDATION_ERROR", `Archive contains more than ${ARCHIVE_LIMITS.maxFiles} files.`, 400);
    const path = validateArchiveEntry({ path: rawPath, size: content.byteLength });
    if (seen.has(path)) throw new AppError("VALIDATION_ERROR", `Archive contains duplicate entry ${path}.`, 400);
    seen.add(path);
    total += content.byteLength;
    if (total > ARCHIVE_LIMITS.maxTotalBytes) throw new AppError("VALIDATION_ERROR", "Archive expands beyond the 15 MB uncompressed limit.", 400);
    if (content.includes(0) && isAllowedStaticBinary(path)) {
      // Preserve static binary assets (images/fonts/media) as data URIs in the
      // text file store so previews/templates keep them instead of dropping them.
      files.push({ path, content: binaryAsDataUri(path, content) });
      continue;
    }
    files.push({ path, content: assertTextFile(path, content) });
  }
  if (files.length === 0) throw new AppError("VALIDATION_ERROR", "ZIP archive contains no files.", 400);
  return finishFiles(files, "zip");
}

function parseGitHubUrl(input: string): {
  owner: string;
  repo: string;
  kind: "repo" | "tree" | "blob";
  branch?: string;
  subpath?: string;
} {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new AppError("VALIDATION_ERROR", "Enter a valid GitHub repository URL.", 400);
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") {
    throw new AppError("VALIDATION_ERROR", "Only https://github.com/{owner}/{repo} URLs are allowed.", 400);
  }
  const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/").map((p) => decodeURIComponent(p));
  if (parts.length < 2 || !/^[A-Za-z0-9_.-]+$/.test(parts[0] ?? "") || !/^[A-Za-z0-9_.-]+$/.test(parts[1] ?? "")) {
    throw new AppError("VALIDATION_ERROR", "GitHub URL must look like https://github.com/owner/repo.", 400);
  }
  const owner = parts[0] as string;
  const repo = (parts[1] ?? "").replace(/\.git$/, "");
  const mode = parts[2];
  if ((mode === "tree" || mode === "blob") && parts[3]) {
    const branch = parts[3];
    if (!/^[A-Za-z0-9._-]+$/.test(branch) || branch.startsWith("-") || branch.includes("..")) {
      throw new AppError("VALIDATION_ERROR", "GitHub branch name contains unsafe characters.", 400);
    }
    const rawSubpath = parts.slice(4).join("/").replace(/^\/+|\/+$/g, "");
    const subpath = rawSubpath ? validateProjectPath(rawSubpath) : undefined;
    return { owner, repo, kind: mode, branch, ...(subpath ? { subpath } : {}) };
  }
  return { owner, repo, kind: "repo" };
}

/**
 * Shallow-clones a public GitHub repository (root, /tree/{branch}/{subdir}, or
 * /blob/{branch}/{file.html}) into a temporary directory, rejects symlinks,
 * binary and oversized files, and returns validated text files.
 */
export async function ingestGitHubRepo(url: string): Promise<IngestedTemplate> {
  const { owner, repo, kind, branch, subpath } = parseGitHubUrl(url);
  const dir = await mkdtemp(join(tmpdir(), "getlayers-git-"));
  try {
    const args = [
      "-c", "protocol.version=2",
      "-c", "core.symlinks=false",
      "-c", "core.hooksPath=/dev/null",
      "-c", "credential.helper=",
      "clone", "--depth", "1", "--single-branch", "--no-tags", ...(branch ? ["--branch", branch] : []), `https://github.com/${owner}/${repo}.git`, dir,
    ];
    const ambient = rawEnv();
    const safeEnv = {
      PATH: ambient.PATH ?? "",
      ...(ambient.SystemRoot ? { SystemRoot: ambient.SystemRoot } : {}),
      ...(ambient.COMSPEC ? { COMSPEC: ambient.COMSPEC } : {}),
      HOME: dir,
      TMPDIR: dir,
      NODE_ENV: "production",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "echo",
      GIT_CONFIG_NOSYSTEM: "1",
    } as NodeJS.ProcessEnv;
    try {
      await execFileAsync("git", args, {
        timeout: 60_000,
        windowsHide: true,
        env: safeEnv,
        maxBuffer: 1024 * 1024,
      });
    } catch (error) {
      throw new AppError("PROVIDER_ERROR", `Could not clone repository: ${error instanceof Error ? error.message.split("\n")[0] : "git failed"}`, 422);
    }

    // Direct single HTML file import: /blob/{branch}/{path/to/file.html}
    if (kind === "blob" && subpath) {
      const targetFile = join(dir, subpath);
      const info = await lstat(targetFile).catch(() => null);
      if (!info || info.isSymbolicLink() || !info.isFile()) {
        throw new AppError("VALIDATION_ERROR", `File "${subpath}" was not found in branch "${branch ?? "default"}".`, 422);
      }
      if (!/\.html?$/i.test(subpath)) {
        throw new AppError("VALIDATION_ERROR", "Direct GitHub file URLs must point to an .html file.", 400);
      }
      if (info.size > ARCHIVE_LIMITS.maxFileBytes) {
        throw new AppError("VALIDATION_ERROR", `File "${subpath}" exceeds the 2 MB limit.`, 400);
      }
      const html = assertTextFile("index.html", await readFile(targetFile));
      return { files: [{ path: "index.html", content: html }], indexHtml: html, source: "git" };
    }

    const walkRoot = subpath ? join(dir, subpath) : dir;
    const rootInfo = await lstat(walkRoot).catch(() => null);
    if (!rootInfo || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      throw new AppError("VALIDATION_ERROR", `Folder "${subpath ?? "/"}" was not found in branch "${branch ?? "default"}".`, 422);
    }

    const files: { path: string; content: string }[] = [];
    let total = 0;
    const walk = async (current: string): Promise<void> => {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const full = join(current, entry.name);
        const info = await lstat(full);
        if (info.isSymbolicLink()) throw new AppError("VALIDATION_ERROR", "Repository contains symlinks, which are rejected.", 400);
        if (info.isDirectory()) {
          await walk(full);
          continue;
        }
        if (!info.isFile()) continue;
        if (files.length >= ARCHIVE_LIMITS.maxFiles) throw new AppError("VALIDATION_ERROR", `Repository contains more than ${ARCHIVE_LIMITS.maxFiles} files.`, 400);
        const path = validateArchiveEntry({ path: relative(walkRoot, full).replace(/\\/g, "/"), size: info.size });
        total += info.size;
        if (total > ARCHIVE_LIMITS.maxTotalBytes) throw new AppError("VALIDATION_ERROR", "Repository exceeds the 15 MB source limit.", 400);
        const bytes = await readFile(full);
        if (bytes.includes(0) && isAllowedStaticBinary(path)) {
          files.push({ path, content: binaryAsDataUri(path, bytes) });
          continue;
        }
        files.push({ path, content: assertTextFile(path, bytes) });
      }
    };
    await walk(walkRoot);
    return finishFiles(files, "git");
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
