import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "@getlayers/shared";

export const PRIVATE_STORAGE_BUCKETS = ["template-assets", "project-files", "deployment-artifacts", "invoices"] as const;
export const PUBLIC_STORAGE_BUCKETS = ["thumbnails"] as const;
export type StorageBucket = (typeof PRIVATE_STORAGE_BUCKETS)[number] | (typeof PUBLIC_STORAGE_BUCKETS)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validates an object path against the `orgs/{org_id}/...` convention before
 * any Storage call. Rejects traversal, absolute paths, backslashes, hidden
 * segments, control characters, overlapping prefixes and over-long paths.
 */
export function assertOrgObjectPath(orgId: string, path: string): string {
  if (!UUID_RE.test(orgId)) throw new AppError("VALIDATION_ERROR", "A valid workspace id is required for storage access.", 400);
  if (typeof path !== "string" || path.length === 0 || path.length > 512) {
    throw new AppError("VALIDATION_ERROR", "Storage path is missing or too long.", 400);
  }
  if (path.includes("\\") || path.includes("\0") || /[\u0000-\u001f\u007f]/.test(path) || path.startsWith("/")) {
    throw new AppError("VALIDATION_ERROR", "Storage path contains unsafe characters.", 400);
  }
  const segments = path.split("/");
  if (segments.length < 3) throw new AppError("VALIDATION_ERROR", "Storage path must include a file name.", 400);
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment.startsWith(".") || segment.trim() !== segment) {
      throw new AppError("VALIDATION_ERROR", "Storage path traversal or hidden segments are not allowed.", 400);
    }
  }
  if (segments[0] !== "orgs" || segments[1] !== orgId) {
    throw new AppError("FORBIDDEN", "Storage path does not belong to the active workspace.", 403);
  }
  return segments.join("/");
}

/** Builds a tenant-scoped storage key: `orgs/{orgId}/{...parts}`. */
export function orgObjectPath(orgId: string, ...parts: string[]): string {
  const joined = parts.filter((part) => typeof part === "string" && part.length > 0).join("/");
  return assertOrgObjectPath(orgId, `orgs/${orgId}/${joined}`);
}

/**
 * Mints a short-lived signed URL with a user-scoped (RLS-bound) Supabase client.
 * Never call this with a service-role client: Storage RLS is the tenant gate.
 */
export async function createSignedUrl(
  userScopedClient: SupabaseClient,
  input: { bucket: StorageBucket; orgId: string; path: string; expiresInSeconds?: number },
): Promise<string> {
  const allowed: readonly string[] = [...PRIVATE_STORAGE_BUCKETS, ...PUBLIC_STORAGE_BUCKETS];
  if (!allowed.includes(input.bucket)) throw new AppError("VALIDATION_ERROR", "Unknown storage bucket.", 400);
  const fullPath = input.bucket === "thumbnails" ? input.path.replace(/^\/+/, "") : assertOrgObjectPath(input.orgId, input.path);
  if (input.bucket === "thumbnails" && (fullPath.includes("..") || fullPath.includes("\\") || fullPath.startsWith("/"))) {
    throw new AppError("VALIDATION_ERROR", "Thumbnail path is unsafe.", 400);
  }
  const expiresIn = Math.max(30, Math.min(input.expiresInSeconds ?? 300, 3600));
  const { data, error } = await userScopedClient.storage.from(input.bucket).createSignedUrl(fullPath, expiresIn);
  if (error || !data?.signedUrl) throw new AppError("NOT_FOUND", `Could not create a signed URL: ${error?.message ?? "not found"}`, 404);
  return data.signedUrl;
}

export async function uploadOrgObject(
  userScopedClient: SupabaseClient,
  input: { bucket: (typeof PRIVATE_STORAGE_BUCKETS)[number]; orgId: string; path: string; body: Blob | ArrayBuffer | Uint8Array; contentType?: string },
): Promise<string> {
  const fullPath = assertOrgObjectPath(input.orgId, input.path);
  const { error } = await userScopedClient.storage.from(input.bucket).upload(fullPath, input.body, {
    upsert: true,
    ...(input.contentType ? { contentType: input.contentType } : {}),
  });
  if (error) throw new AppError("PROVIDER_ERROR", `Storage upload failed: ${error.message}`, 502);
  return fullPath;
}
