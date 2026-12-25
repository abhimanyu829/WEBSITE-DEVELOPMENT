import { getStore, nowIso } from "@getlayers/db";
import { AppError } from "@getlayers/shared";

/**
 * Validates an approved break-glass request from the existing Phase 33/35
 * security workflow (MFA verified, dual approval where required, unexpired).
 * Used for emergency failover, locked subdomain changes and tunnel token rotation.
 */
export async function requireApprovedBreakGlass(input: {
  requestId: string | null | undefined;
  action: string;
  targetType: string;
  targetId: string | null;
  actorUserId?: string | null;
  requiredPermission?: string | null;
}): Promise<{ requestId: string; approverId: string | null }> {
  if (!input.requestId) {
    throw new AppError("FORBIDDEN", `Break-glass approval (MFA verified${input.action.includes("subdomain") || input.action.includes("tunnel") ? ", dual approval where required" : ""}) is required to ${input.action}.`, 403, {
      code: "BREAK_GLASS_REQUIRED",
      action: input.action,
    });
  }
  const store = getStore();
  const request = await store.getOne<Record<string, unknown>>("security_break_glass_requests", { id: input.requestId });
  if (!request) throw new AppError("NOT_FOUND", "Break-glass request not found.", 404);
  if (request.status !== "approved" || request.mfa_verified !== true) {
    throw new AppError("FORBIDDEN", "Break-glass request is not approved or strong authentication (MFA) was not verified.", 403, { code: "BREAK_GLASS_NOT_APPROVED" });
  }
  if (!request.second_approver_id) {
    throw new AppError("FORBIDDEN", "Break-glass request requires approval by a second administrator (dual approval).", 403, { code: "DUAL_APPROVAL_REQUIRED" });
  }
  if (request.used_at) {
    throw new AppError("FORBIDDEN", "Break-glass request has already been used.", 403, { code: "BREAK_GLASS_USED" });
  }
  const expiresAt = Date.parse(String(request.expires_at ?? ""));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new AppError("FORBIDDEN", "Break-glass request has expired.", 403, { code: "BREAK_GLASS_EXPIRED" });
  }
  if (request.target_type && String(request.target_type) !== input.targetType) {
    throw new AppError("FORBIDDEN", "Break-glass request targets a different resource type.", 403, { code: "BREAK_GLASS_TARGET_MISMATCH" });
  }
  if (request.target_id && input.targetId && String(request.target_id) !== input.targetId && String(request.target_id) !== "*") {
    throw new AppError("FORBIDDEN", "Break-glass request targets a different resource.", 403, { code: "BREAK_GLASS_TARGET_MISMATCH" });
  }
  if (input.requiredPermission && String(request.permission ?? "") !== input.requiredPermission) {
    throw new AppError("FORBIDDEN", "Break-glass request is for a different permission.", 403, { code: "BREAK_GLASS_PERMISSION_MISMATCH" });
  }
  if (input.actorUserId) {
    const requester = String(request.admin_user_id ?? "");
    const approver = String(request.second_approver_id ?? "");
    if (input.actorUserId !== requester && input.actorUserId !== approver) {
      throw new AppError("FORBIDDEN", "Break-glass request is bound to a different administrator.", 403, { code: "BREAK_GLASS_ACTOR_MISMATCH" });
    }
  }
  const claimed = await store.updateRows("security_break_glass_requests", { id: input.requestId, used_at: null }, { used_at: nowIso() });
  if (claimed.length === 0) {
    throw new AppError("FORBIDDEN", "Break-glass request has already been used.", 403, { code: "BREAK_GLASS_USED" });
  }
  return { requestId: input.requestId, approverId: typeof request.second_approver_id === "string" ? request.second_approver_id : null };
}

export function requireAdminReason(reason: string | null | undefined, action: string, minLength = 4): string {
  const trimmed = String(reason ?? "").trim();
  if (trimmed.length < minLength) throw new AppError("VALIDATION_ERROR", `A reason of at least ${minLength} characters is required to ${action}.`, 400);
  return trimmed;
}
