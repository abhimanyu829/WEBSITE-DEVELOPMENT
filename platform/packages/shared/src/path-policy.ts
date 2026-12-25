import { AppError } from "./errors";

const WINDOWS_RESERVED = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

/**
 * Validates and normalises any path that may be written by an admin upload,
 * an AI tool call, or a user. This is the single source of truth for path
 * safety across the BFF, AI pipeline and MCP surface.
 */
export function validateProjectPath(input: string): string {
  if (typeof input !== "string") {
    throw new AppError("VALIDATION_ERROR", "File path must be a string.");
  }
  if (input.length === 0 || input.length > 240) {
    throw new AppError("VALIDATION_ERROR", "File path must be between 1 and 240 characters.");
  }
  if (input.includes("\0") || /[\u0000-\u001f\u007f]/.test(input)) {
    throw new AppError("VALIDATION_ERROR", "File path contains control characters.");
  }
  if (/^[a-zA-Z]:/.test(input) || input.startsWith("/") || input.startsWith("\\")) {
    throw new AppError("VALIDATION_ERROR", "Absolute paths are not allowed.");
  }
  const normalised = input.replace(/\\/g, "/").replace(/\/+/g, "/");
  const segments = normalised.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new AppError("VALIDATION_ERROR", "Path traversal is not allowed.");
    }
    if (segment.startsWith(".")) {
      throw new AppError("VALIDATION_ERROR", "Hidden files and folders are not allowed.");
    }
    if (segment.trim() !== segment || segment.endsWith(".") || segment.endsWith(" ")) {
      throw new AppError("VALIDATION_ERROR", "File path contains unsafe whitespace.");
    }
    if (/[<>:"|?*]/.test(segment)) {
      throw new AppError("VALIDATION_ERROR", "File path contains unsupported characters.");
    }
    const base = segment.split(".")[0]?.toLowerCase() ?? "";
    if (WINDOWS_RESERVED.has(base)) {
      throw new AppError("VALIDATION_ERROR", "File path uses a reserved system name.");
    }
  }
  return segments.join("/");
}

export function slugify(input: string): string {
  const slug = input
    .replace(/[øØ]/g, "o")
    .replace(/[æÆ]/g, "ae")
    .replace(/[œŒ]/g, "oe")
    .replace(/[ß]/g, "ss")
    .replace(/[łŁ]/g, "l")
    .replace(/[đĐ]/g, "d")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return slug || "untitled";
}

export function shortId(length = 8): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, length);
}
