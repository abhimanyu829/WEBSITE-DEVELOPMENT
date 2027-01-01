import { createHash } from "node:crypto";
import { validateProjectPath } from "@getlayers/shared";
import { isSensitivePath, type ProjectFile } from "@getlayers/studio-code-intel";

export const MAX_PATCH_BYTES = Number.POSITIVE_INFINITY;
export const MAX_WRITE_FILE_EXISTING_BYTES = Number.POSITIVE_INFINITY;
export const MAX_WRITE_FILE_CONTENT_BYTES = Number.POSITIVE_INFINITY;

export type PatchErrorCode =
  | "PATH_INVALID"
  | "PATH_BLOCKED"
  | "PATCH_EMPTY"
  | "PATCH_TOO_LARGE"
  | "PATCH_SEARCH_NOT_FOUND"
  | "PATCH_SEARCH_AMBIGUOUS"
  | "READ_BEFORE_WRITE_REQUIRED"
  | "WRITE_FILE_TOO_LARGE"
  | "FILE_NOT_FOUND";

export interface PatchValidation {
  ok: boolean;
  code?: PatchErrorCode;
  message?: string;
  occurrences?: number;
  path?: string;
  searchHash?: string;
  replaceHash?: string;
}

export function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function validatePatchPath(pathInput: string): { ok: boolean; path?: string; code?: PatchErrorCode; message?: string } {
  if (typeof pathInput !== "string" || pathInput.trim().length === 0) {
    return { ok: false, code: "PATH_INVALID", message: "File path is required." };
  }
  // Check secret-file policy before generic path validation so .env/secrets always report PATH_BLOCKED.
  if (isSensitivePath(pathInput)) {
    return { ok: false, code: "PATH_BLOCKED", message: `Editing ${pathInput.trim()} is denied by the secret file policy.` };
  }
  try {
    const path = validateProjectPath(pathInput);
    if (isSensitivePath(path)) return { ok: false, code: "PATH_BLOCKED", message: `Editing ${path} is denied by the secret file policy.` };
    return { ok: true, path };
  } catch (error) {
    return { ok: false, code: "PATH_INVALID", message: error instanceof Error ? error.message : "Invalid project path." };
  }
}

export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while (true) {
    const found = haystack.indexOf(needle, index);
    if (found < 0) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

export interface ValidatePatchInput {
  files: ProjectFile[];
  readPaths?: ReadonlySet<string>;
  path: string;
  search: string;
  replace: string;
  occurrence?: "exact_once" | "all" | undefined;
  maxBytes?: number | undefined;
  requireRead?: boolean | undefined;
}

/**
 * Validates a search/replace patch inside the user's isolated workspace copy:
 * path policy + secret denial, exact-once occurrence validation, optional
 * caller-supplied byte cap, and mandatory read-before-write enforcement.
 */
export function validatePatch(input: ValidatePatchInput): PatchValidation {
  const pathResult = validatePatchPath(input.path);
  if (!pathResult.ok || !pathResult.path) return { ok: false, code: pathResult.code ?? "PATH_INVALID", message: pathResult.message ?? "Invalid project path." };
  const path = pathResult.path;
  const search = String(input.search ?? "");
  const replace = String(input.replace ?? "");
  if (!search) return { ok: false, code: "PATCH_EMPTY", message: "Patch search text must not be empty.", path };
  if (typeof input.maxBytes === "number" && Number.isFinite(input.maxBytes)) {
    const maxBytes = Math.max(1, Math.trunc(input.maxBytes));
    if (Buffer.byteLength(search) > maxBytes || Buffer.byteLength(replace) > maxBytes) {
      return { ok: false, code: "PATCH_TOO_LARGE", message: `Patch exceeds the ${maxBytes} byte limit; split it into smaller patches.`, path };
    }
  }
  if (input.requireRead !== false && input.readPaths && !input.readPaths.has(path)) {
    return { ok: false, code: "READ_BEFORE_WRITE_REQUIRED", message: `Read ${path} with read_file or grep before patching it.`, path };
  }
  const file = input.files.find((f) => f.path === path);
  if (!file) return { ok: false, code: "FILE_NOT_FOUND", message: `File ${path} does not exist. Use list_files or create it with write_file.`, path };
  const occurrences = countOccurrences(file.content, search);
  if (occurrences === 0) {
    return { ok: false, code: "PATCH_SEARCH_NOT_FOUND", message: `Search text was not found in ${path}. Read the latest file and retry with an exact snippet.`, path, occurrences: 0, searchHash: hashText(search), replaceHash: hashText(replace) };
  }
  if ((input.occurrence ?? "exact_once") === "exact_once" && occurrences !== 1) {
    return {
      ok: false,
      code: "PATCH_SEARCH_AMBIGUOUS",
      message: `Search text occurs ${occurrences} times in ${path}; include more surrounding context so it occurs exactly once.`,
      path,
      occurrences,
      searchHash: hashText(search),
      replaceHash: hashText(replace),
    };
  }
  return { ok: true, path, occurrences, searchHash: hashText(search), replaceHash: hashText(replace) };
}

export function applyPatchToFiles(files: ProjectFile[], path: string, search: string, replace: string, occurrence: "exact_once" | "all" = "exact_once"): { files: ProjectFile[]; replacements: number } {
  let replacements = 0;
  const next = files.map((file) => {
    if (file.path !== path) return file;
    if (occurrence === "all") {
      const parts = file.content.split(search);
      replacements = parts.length - 1;
      return { ...file, content: parts.join(replace) };
    }
    replacements = 1;
    return { ...file, content: file.content.replace(search, () => replace) };
  });
  return { files: next, replacements };
}

export function validateWriteFile(input: {
  files: ProjectFile[];
  readPaths?: ReadonlySet<string>;
  path: string;
  content: string;
  maxContentBytes?: number | undefined;
  maxExistingBytes?: number | undefined;
  requireRead?: boolean | undefined;
}): PatchValidation {
  const pathResult = validatePatchPath(input.path);
  if (!pathResult.ok || !pathResult.path) return { ok: false, code: pathResult.code ?? "PATH_INVALID", message: pathResult.message ?? "Invalid project path." };
  const path = pathResult.path;
  const content = String(input.content ?? "");
  if (typeof input.maxContentBytes === "number" && Number.isFinite(input.maxContentBytes)) {
    const maxContentBytes = Math.max(1, Math.trunc(input.maxContentBytes));
    if (Buffer.byteLength(content) > maxContentBytes) {
      return { ok: false, code: "WRITE_FILE_TOO_LARGE", message: `File content exceeds ${maxContentBytes} bytes.`, path };
    }
  }
  const existing = input.files.find((f) => f.path === path);
  if (existing) {
    if (typeof input.maxExistingBytes === "number" && Number.isFinite(input.maxExistingBytes)) {
      const maxExistingBytes = Math.max(1, Math.trunc(input.maxExistingBytes));
      if (Buffer.byteLength(existing.content) >= maxExistingBytes) {
        return { ok: false, code: "WRITE_FILE_TOO_LARGE", message: `write_file is limited to files under ${Math.round(maxExistingBytes / 1024)} KB. Use write_patch for ${path}.`, path };
      }
    }
    if (input.requireRead !== false && input.readPaths && !input.readPaths.has(path)) {
      return { ok: false, code: "READ_BEFORE_WRITE_REQUIRED", message: `Read ${path} before rewriting it.`, path };
    }
  }
  return { ok: true, path, occurrences: 0, searchHash: hashText(""), replaceHash: hashText(content) };
}
