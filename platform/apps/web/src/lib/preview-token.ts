import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "@getlayers/shared";
import { env } from "@/lib/env";

function previewSecret(): string {
  const configured = env.previewTokenSecret || env.mcpInternalSecret || env.clerkSecretKey;
  if (configured && configured.length >= 16) return configured;
  if (env.isDemoMode) return "getlayers-local-preview-secret";
  throw new AppError("INTERNAL_ERROR", "PREVIEW_TOKEN_SECRET is not configured.", 500);
}

export interface PreviewBinding {
  orgId: string;
  userId?: string | null;
}

function sign(projectId: string, orgId: string, exp: number, userId: string): string {
  return createHmac("sha256", previewSecret()).update(`${projectId}.${orgId}.${exp}.${userId}`).digest("hex");
}

/**
 * Mints a short-lived signed preview URL bound to the workspace (and, when
 * available, the requesting user). The preview route verifies the HMAC, checks
 * expiry and confirms the project still belongs to the bound org.
 */
export function createSignedPreviewUrl(projectId: string, ttlSeconds: number, binding: PreviewBinding): { url: string; expiresAt: string } {
  if (!binding.orgId) throw new AppError("VALIDATION_ERROR", "Preview links require a workspace binding.", 400);
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(ttlSeconds, 3600));
  const userId = binding.userId ?? "";
  const token = sign(projectId, binding.orgId, exp, userId);
  const params = new URLSearchParams({ org: binding.orgId, exp: String(exp), token });
  if (userId) params.set("uid", userId);
  return {
    url: `${env.appUrl}/preview/${projectId}?${params.toString()}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifySignedPreview(projectId: string, input: { orgId: string | null; exp: string | null; token: string | null; userId: string | null }): { ok: boolean; reason?: string } {
  if (!input.orgId || !input.exp || !input.token) return { ok: false, reason: "Missing preview token parameters." };
  const exp = Number(input.exp);
  if (!Number.isFinite(exp)) return { ok: false, reason: "Invalid preview token." };
  if (exp * 1000 < Date.now()) return { ok: false, reason: "Preview link has expired." };
  const expected = sign(projectId, input.orgId, exp, input.userId ?? "");
  try {
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(input.token, "hex");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "Invalid preview token." };
  } catch {
    return { ok: false, reason: "Invalid preview token." };
  }
  return { ok: true };
}
