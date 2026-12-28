import { createHash } from "node:crypto";
import type { TemplateBuildStatus, TemplateRow, TemplateVersionRow } from "@getlayers/shared";

export interface TemplateSnapshotFile {
  path: string;
  content: string;
  sha256: string;
  bytes: number;
}

export interface TemplateSnapshotData {
  schemaVersion: 1;
  templateId: string;
  version: number;
  slug: string;
  title: string;
  description: string;
  category: string;
  framework: string;
  tier: string;
  promptText: string;
  tags: string[];
  files: TemplateSnapshotFile[];
  contentHash: string;
  frozenAt: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function normalizeTemplateSnapshotFiles(files: Array<{ path: string; content: string }>): TemplateSnapshotFile[] {
  const unique = new Map<string, TemplateSnapshotFile>();
  for (const file of files) {
    const path = String(file.path ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!path) continue;
    const content = String(file.content ?? "");
    unique.set(path, { path, content, sha256: sha256(content), bytes: Buffer.byteLength(content, "utf8") });
  }
  return Array.from(unique.values()).sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Immutable template snapshot. The content hash covers every file (path +
 * SHA-256) and the template's descriptive metadata, so any post-publish change
 * is detectable and old snapshots remain verifiable forever.
 */
export function buildTemplateSnapshot(
  template: Pick<TemplateRow, "id" | "slug" | "title" | "description" | "category" | "framework" | "tier" | "prompt_text" | "tags">,
  files: Array<{ path: string; content: string }>,
  version: number,
  frozenAt = new Date().toISOString(),
): TemplateSnapshotData {
  const normalized = normalizeTemplateSnapshotFiles(files);
  const hashInput = {
    schemaVersion: 1,
    templateId: template.id,
    version,
    slug: template.slug,
    title: template.title,
    description: template.description,
    category: template.category,
    framework: template.framework,
    tier: template.tier,
    promptText: template.prompt_text,
    tags: [...(template.tags ?? [])].sort(),
    files: normalized.map((file) => ({ path: file.path, sha256: file.sha256, bytes: file.bytes })),
  };
  return {
    schemaVersion: 1,
    templateId: template.id,
    version,
    slug: template.slug,
    title: template.title,
    description: template.description,
    category: template.category,
    framework: template.framework,
    tier: template.tier,
    promptText: template.prompt_text,
    tags: [...(template.tags ?? [])],
    files: normalized,
    contentHash: sha256(JSON.stringify(hashInput)),
    frozenAt,
  };
}

export function parseTemplateSnapshot(value: unknown): TemplateSnapshotData | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1) return null;
  if (typeof record.templateId !== "string" || typeof record.contentHash !== "string" || typeof record.version !== "number") return null;
  if (!Array.isArray(record.files)) return null;
  const files: TemplateSnapshotFile[] = [];
  for (const entry of record.files) {
    if (!entry || typeof entry !== "object") return null;
    const file = entry as Record<string, unknown>;
    if (typeof file.path !== "string" || typeof file.content !== "string" || typeof file.sha256 !== "string") return null;
    files.push({
      path: file.path,
      content: file.content,
      sha256: file.sha256,
      bytes: typeof file.bytes === "number" ? file.bytes : Buffer.byteLength(file.content, "utf8"),
    });
  }
  return {
    schemaVersion: 1,
    templateId: record.templateId,
    version: record.version,
    slug: typeof record.slug === "string" ? record.slug : "",
    title: typeof record.title === "string" ? record.title : "",
    description: typeof record.description === "string" ? record.description : "",
    category: typeof record.category === "string" ? record.category : "",
    framework: typeof record.framework === "string" ? record.framework : "",
    tier: typeof record.tier === "string" ? record.tier : "free",
    promptText: typeof record.promptText === "string" ? record.promptText : "",
    tags: Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === "string") : [],
    files,
    contentHash: record.contentHash,
    frozenAt: typeof record.frozenAt === "string" ? record.frozenAt : "",
  };
}

export function templateSnapshotFromRow(row: TemplateVersionRow | null | undefined): TemplateSnapshotData | null {
  if (!row) return null;
  return parseTemplateSnapshot(row.snapshot);
}

export function snapshotFilesMap(snapshot: TemplateSnapshotData): Map<string, TemplateSnapshotFile> {
  return new Map(snapshot.files.map((file) => [file.path, file]));
}

export function snapshotBuildStatus(template: TemplateRow): TemplateBuildStatus {
  return template.build_status;
}
