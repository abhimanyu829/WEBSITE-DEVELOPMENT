import { createHash } from "node:crypto";
import { getStore, nowIso } from "@getlayers/db";
import { isSensitivePath, redactSecrets } from "@getlayers/context-security";
import { AppError, validateProjectPath, type AuthContext } from "@getlayers/shared";
import { requireEditorProject } from "./access";

export const MAX_ASSET_BYTES = 4 * 1024 * 1024;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

const ALLOWED_MIME_EXTENSIONS: Record<string, string[]> = {
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/gif": [".gif"],
  "image/webp": [".webp"],
  "image/svg+xml": [".svg"],
  "image/x-icon": [".ico"],
  "image/vnd.microsoft.icon": [".ico"],
  "font/woff": [".woff"],
  "font/woff2": [".woff2"],
  "font/ttf": [".ttf"],
  "font/otf": [".otf"],
};

export interface AssetView {
  id: string;
  projectId: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  status: string;
  contentUrl: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function startsWithBytes(buffer: Buffer, bytes: number[]): boolean {
  if (buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) if (buffer[i] !== bytes[i]) return false;
  return true;
}

function looksLikeSvg(buffer: Buffer): boolean {
  const head = buffer.subarray(0, Math.min(buffer.length, 4096)).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<svg") || head.startsWith("<?xml");
}

function validateSvg(buffer: Buffer): void {
  const text = buffer.toString("utf8");
  if (text.length > 512_000) throw new AppError("VALIDATION_ERROR", "SVG assets must be smaller than 500 KB.", 400);
  if (/<!doctype|<!entity|<\?xml-stylesheet/i.test(text)) throw new AppError("VALIDATION_ERROR", "SVG assets with DOCTYPE or entities are not allowed.", 400);
  if (/<script\b|<foreignObject\b|<iframe\b|<object\b|<embed\b|<use\b[^>]*href\s*=\s*["']https?:/i.test(text)) throw new AppError("VALIDATION_ERROR", "SVG assets must not contain scripts, embedded documents or external resources.", 400);
  if (/\son[a-z]+\s*=/i.test(text)) throw new AppError("VALIDATION_ERROR", "SVG assets must not contain event handler attributes.", 400);
  if (/(?:href|xlink:href)\s*=\s*["']\s*(?:javascript:|data:|https?:|file:)/i.test(text)) throw new AppError("VALIDATION_ERROR", "SVG assets must not reference external or script URLs.", 400);
  if (/javascript:|vbscript:|expression\s*\(/i.test(text)) throw new AppError("VALIDATION_ERROR", "SVG assets contain prohibited active content.", 400);
  if (/\u0000/.test(text)) throw new AppError("VALIDATION_ERROR", "SVG assets contain invalid bytes.", 400);
}

function detectMime(buffer: Buffer, declaredMime: string): string {
  if (startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWithBytes(buffer, [0xff, 0xd8, 0xff])) return "image/jpeg";
  const ascii = buffer.subarray(0, 16).toString("ascii");
  if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) return "image/gif";
  if (ascii.startsWith("RIFF") && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (startsWithBytes(buffer, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
  if (ascii.startsWith("wOFF")) return "font/woff";
  if (ascii.startsWith("wOF2")) return "font/woff2";
  if (startsWithBytes(buffer, [0x00, 0x01, 0x00, 0x00]) || ascii.startsWith("true")) return "font/ttf";
  if (ascii.startsWith("OTTO")) return "font/otf";
  if (looksLikeSvg(buffer)) return "image/svg+xml";
  // Fall back only when the declared MIME is itself allowlisted and no binary signature contradicts it.
  if (declaredMime === "image/svg+xml" && looksLikeSvg(buffer)) return "image/svg+xml";
  throw new AppError("VALIDATION_ERROR", "Unsupported or mismatched asset file type.", 400, { code: "ASSET_TYPE_NOT_ALLOWED" });
}

function normalizeAssetPath(inputPath: string | undefined, name: string | undefined, mimeType: string): string {
  const allowedExtensions = ALLOWED_MIME_EXTENSIONS[mimeType] ?? [];
  const rawName = (name ?? "asset").replace(/\\/g, "/").split("/").pop() ?? "asset";
  const safeName = rawName.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "asset";
  let clean = typeof inputPath === "string" && inputPath.trim() ? inputPath.trim().replace(/\\/g, "/") : `public/assets/${safeName}`;
  if (!/^(?:public\/)?assets\//.test(clean)) clean = `public/assets/${clean.replace(/^\/+/, "")}`;
  let normalized: string;
  try {
    normalized = validateProjectPath(clean);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid asset path.", 400);
  }
  if (isSensitivePath(normalized) || normalized.split("/").some((segment) => segment.startsWith("."))) {
    throw new AppError("FORBIDDEN", "Asset path is not allowed.", 403);
  }
  if (normalized.length > 180) throw new AppError("VALIDATION_ERROR", "Asset path is too long.", 400);
  const lower = normalized.toLowerCase();
  if (!allowedExtensions.some((ext) => lower.endsWith(ext))) {
    throw new AppError("VALIDATION_ERROR", `Asset extension must match ${mimeType}. Allowed: ${allowedExtensions.join(", ")}`, 400);
  }
  if (!/\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf)$/i.test(normalized)) {
    throw new AppError("VALIDATION_ERROR", "Executable or unsupported asset extensions are not allowed.", 400);
  }
  return normalized;
}

function rowToView(row: Record<string, unknown>): AssetView {
  const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? (row.metadata as Record<string, unknown>) : {};
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    path: String(row.path),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes ?? 0),
    sha256: String(row.sha256 ?? ""),
    status: String(row.status ?? "active"),
    contentUrl: `/api/editor/projects/${encodeURIComponent(String(row.project_id))}/assets/${encodeURIComponent(String(row.id))}/content`,
    metadata,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? row.created_at ?? ""),
  };
}

export async function uploadAsset(input: {
  auth: AuthContext;
  projectId: string;
  name?: string;
  path?: string;
  mimeType: string;
  contentBase64: string;
}): Promise<AssetView> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const mimeType = String(input.mimeType ?? "").trim().toLowerCase().slice(0, 80);
  if (!ALLOWED_MIME_EXTENSIONS[mimeType]) throw new AppError("VALIDATION_ERROR", "This asset MIME type is not allowed.", 400, { code: "ASSET_TYPE_NOT_ALLOWED" });
  const base64 = String(input.contentBase64 ?? "").replace(/\s+/g, "");
  if (!base64 || base64.length > Math.ceil((MAX_ASSET_BYTES * 4) / 3) + 16 || !BASE64_PATTERN.test(base64)) {
    throw new AppError("VALIDATION_ERROR", "Asset content is not valid base64 or exceeds the size limit.", 400);
  }
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length === 0) throw new AppError("VALIDATION_ERROR", "Asset file is empty.", 400);
  if (buffer.length > MAX_ASSET_BYTES) throw new AppError("VALIDATION_ERROR", "Asset exceeds the 4 MB limit.", 413, { code: "ASSET_TOO_LARGE" });
  const detected = detectMime(buffer, mimeType);
  if (detected !== mimeType && !(mimeType.startsWith("image/") && detected === "image/x-icon" && mimeType === "image/vnd.microsoft.icon")) {
    throw new AppError("VALIDATION_ERROR", "Declared asset MIME type does not match its content.", 400);
  }
  if (detected === "image/svg+xml") validateSvg(buffer);
  const path = normalizeAssetPath(input.path, input.name, detected);
  const hash = sha256(buffer);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("project_assets", { project_id: project.id, path });
  const metadata = { originalName: (input.name ?? path.split("/").pop() ?? "asset").slice(0, 120), detectedMime: detected, sha256: hash };
  let row: Record<string, unknown>;
  if (existing) {
    const updated = await store.updateRows(
      "project_assets",
      { id: existing.id },
      { mime_type: detected, size_bytes: buffer.length, sha256: hash, content_base64: buffer.toString("base64"), status: "active", user_id: input.auth.userId, metadata, updated_at: nowIso() },
    );
    row = updated[0] ?? existing;
  } else {
    row = await store.insertRow("project_assets", {
      org_id: input.auth.orgId,
      project_id: project.id,
      user_id: input.auth.userId,
      path,
      mime_type: detected,
      size_bytes: buffer.length,
      sha256: hash,
      content_base64: buffer.toString("base64"),
      status: "active",
      metadata,
      updated_at: nowIso(),
    });
  }
  await store.writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: "editor.asset.uploaded",
    resource_type: "project",
    resource_id: project.id,
    metadata: { assetId: String(row.id), path, mimeType: detected, sizeBytes: buffer.length, sha256: hash.slice(0, 16) },
  });
  return rowToView(row);
}

export async function listAssets(auth: AuthContext, projectId: string): Promise<AssetView[]> {
  const { project } = await requireEditorProject(auth, projectId);
  const rows = await getStore().list<Record<string, unknown>>("project_assets", { org_id: auth.orgId, project_id: project.id, status: "active" }, { orderBy: "created_at", ascending: false, limit: 200 });
  return rows.map(rowToView);
}

export async function getAssetContent(auth: AuthContext, projectId: string, assetId: string): Promise<{ asset: AssetView; bytes: Uint8Array; headers: Record<string, string> }> {
  const { project } = await requireEditorProject(auth, projectId);
  const id = String(assetId ?? "").trim();
  if (!id || id.length > 160 || id.includes("/") || id.includes("\\") || id.includes("..")) throw new AppError("VALIDATION_ERROR", "Asset id is invalid.", 400);
  const row = await getStore().getOne<Record<string, unknown>>("project_assets", { id, org_id: auth.orgId, project_id: project.id, status: "active" });
  if (!row || typeof row.content_base64 !== "string") throw new AppError("NOT_FOUND", "Asset not found.", 404);
  const buffer = Buffer.from(row.content_base64, "base64");
  const mimeType = String(row.mime_type ?? "application/octet-stream");
  const headers: Record<string, string> = {
    "Content-Type": mimeType,
    "Content-Length": String(buffer.length),
    "Cache-Control": "private, max-age=60",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `inline; filename="${String(row.path).split("/").pop()?.replace(/[^A-Za-z0-9._-]/g, "_") ?? "asset"}"`,
  };
  if (mimeType === "image/svg+xml") headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  return { asset: rowToView(row), bytes: new Uint8Array(buffer), headers };
}

export async function deleteAsset(auth: AuthContext, projectId: string, assetId: string): Promise<AssetView> {
  const { project } = await requireEditorProject(auth, projectId);
  const id = String(assetId ?? "").trim();
  if (!id || id.length > 160 || id.includes("/") || id.includes("\\") || id.includes("..")) throw new AppError("VALIDATION_ERROR", "Asset id is invalid.", 400);
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("project_assets", { id, org_id: auth.orgId, project_id: project.id });
  if (!row) throw new AppError("NOT_FOUND", "Asset not found.", 404);
  const updated = await store.updateRows("project_assets", { id }, { status: "deleted", updated_at: nowIso() });
  await store.writeAudit({
    org_id: auth.orgId,
    actor_user_id: auth.userId,
    action: "editor.asset.deleted",
    resource_type: "project",
    resource_id: project.id,
    metadata: { assetId: id, path: String(row.path), pathRedacted: redactSecrets(String(row.path)).text },
  });
  return rowToView(updated[0] ?? { ...row, status: "deleted" });
}
