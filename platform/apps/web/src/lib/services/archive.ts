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
  maxFiles: 100,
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

function assertTextFile(path: string, content: Uint8Array): string {
  if (content.includes(0)) throw new AppError("VALIDATION_ERROR", `Binary file "${path}" is not supported in templates. Inline images as data URIs instead.`, 400);
  return new TextDecoder("utf-8", { fatal: false }).decode(content);
}

function finishFiles(files: { path: string; content: string }[], source: "zip" | "git"): IngestedTemplate {
  const index = files.find((file) => file.path === "index.html");
  if (!index) throw new AppError("VALIDATION_ERROR", "Template archive must contain index.html at its root.", 422);
  const pkg = files.find((file) => file.path === "package.json");
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.content) as { name?: unknown };
      if (!parsed || typeof parsed !== "object" || typeof parsed.name !== "string") throw new Error("package.json needs a name");
    } catch (error) {
      throw new AppError("VALIDATION_ERROR", `Invalid package.json in template: ${error instanceof Error ? error.message : "parse error"}`, 422);
    }
  }
  return { files, indexHtml: index.content, source };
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
    files.push({ path, content: assertTextFile(path, content) });
  }
  if (files.length === 0) throw new AppError("VALIDATION_ERROR", "ZIP archive contains no files.", 400);
  return finishFiles(files, "zip");
}

function parseGitHubUrl(input: string): { owner: string; repo: string; branch?: string } {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Enter a valid GitHub repository URL.", 400);
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") {
    throw new AppError("VALIDATION_ERROR", "Only https://github.com/{owner}/{repo} URLs are allowed.", 400);
  }
  const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (parts.length < 2 || !/^[A-Za-z0-9_.-]+$/.test(parts[0] ?? "") || !/^[A-Za-z0-9_.-]+$/.test(parts[1] ?? "")) {
    throw new AppError("VALIDATION_ERROR", "GitHub URL must look like https://github.com/owner/repo.", 400);
  }
  const repo = (parts[1] ?? "").replace(/\.git$/, "");
  const branch = parts[2] === "tree" && parts[3] ? parts.slice(3).join("/") : undefined;
  if (branch && (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith("-") || branch.includes(".."))) {
    throw new AppError("VALIDATION_ERROR", "GitHub branch name contains unsafe characters.", 400);
  }
  return { owner: parts[0] as string, repo, ...(branch ? { branch } : {}) };
}

/**
 * Shallow-clones a public GitHub repository into a temporary directory,
 * rejects symlinks/binary/oversized files and returns validated text files.
 * Git is invoked without prompts and with a timeout; the temp directory is
 * always removed.
 */
export async function ingestGitHubRepo(url: string): Promise<IngestedTemplate> {
  const { owner, repo, branch } = parseGitHubUrl(url);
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
        const path = validateArchiveEntry({ path: relative(dir, full).replace(/\\/g, "/"), size: info.size });
        total += info.size;
        if (total > ARCHIVE_LIMITS.maxTotalBytes) throw new AppError("VALIDATION_ERROR", "Repository exceeds the 15 MB source limit.", 400);
        files.push({ path, content: assertTextFile(path, await readFile(full)) });
      }
    };
    await walk(dir);
    return finishFiles(files, "git");
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
