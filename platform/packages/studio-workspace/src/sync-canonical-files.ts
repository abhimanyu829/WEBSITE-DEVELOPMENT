import { validateProjectPath } from "@getlayers/shared";
import { isSensitivePath } from "@getlayers/context-security";

export interface CanonicalFile {
  path: string;
  content: string;
}

export interface SandboxSyncTarget {
  syncFiles(sandboxId: string, files: CanonicalFile[], owner?: { orgId?: string; projectId?: string }): Promise<void>;
}

export interface SyncResult {
  sandboxId: string;
  syncedFiles: number;
  syncedBytes: number;
  skipped: string[];
}

/**
 * Re-syncs the canonical project file store into a sandbox working copy.
 * Canonical files remain the source of truth when a sandbox is lost/restarted.
 */
export async function syncCanonicalFiles(input: {
  provider: SandboxSyncTarget;
  sandboxId: string;
  files: CanonicalFile[];
  owner?: { orgId?: string; projectId?: string };
}): Promise<SyncResult> {
  const safe: CanonicalFile[] = [];
  const skipped: string[] = [];
  let bytes = 0;
  for (const file of input.files) {
    try {
      const clean = validateProjectPath(file.path);
      if (isSensitivePath(file.path) || isSensitivePath(clean)) {
        skipped.push(file.path);
        continue;
      }
      const content = typeof file.content === "string" ? file.content : "";
      safe.push({ path: clean, content });
      bytes += content.length;
    } catch {
      skipped.push(file.path);
    }
  }
  await input.provider.syncFiles(input.sandboxId, safe, input.owner);
  return { sandboxId: input.sandboxId, syncedFiles: safe.length, syncedBytes: bytes, skipped };
}

export function canonicalFileDigest(files: CanonicalFile[]): { totalFiles: number; totalBytes: number; paths: string[] } {
  return {
    totalFiles: files.length,
    totalBytes: files.reduce((sum, file) => sum + (typeof file.content === "string" ? file.content.length : 0), 0),
    paths: files.map((file) => file.path).sort(),
  };
}
