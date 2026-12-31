import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin, hasVerifiedServerMfa } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { ALL_SECURITY_PERMISSIONS, type SecurityPermission } from "@/lib/security-permissions";
import { requestBreakGlass, approveBreakGlass } from "@/features/security/security";
import { getStore } from "@getlayers/db";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request"), orgId: z.string().trim().min(1).max(120), permission: z.string().trim().min(1).max(80), targetType: z.string().trim().min(1).max(80), targetId: z.string().trim().min(1).max(120), justification: z.string().trim().min(10).max(1000), mfaVerified: z.boolean() }),
  z.object({ action: z.literal("approve"), requestId: z.string().trim().min(1).max(120), reason: z.string().trim().min(4).max(300) }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.audit.read");
    const requests = await getStore().list<Record<string, unknown>>("security_break_glass_requests", {}, { orderBy: "created_at", ascending: false, limit: 100 });
    return jsonOk({ requests });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.action === "request") {
      if (!ALL_SECURITY_PERMISSIONS.includes(input.permission as SecurityPermission)) return jsonOk({ error: "Unknown security permission." }, 400);
      const serverMfa = await hasVerifiedServerMfa();
      if (!serverMfa) {
        throw new (await import("@getlayers/shared")).AppError("FORBIDDEN", "Server-verified strong authentication (MFA) is required for break-glass access.", 403, { code: "MFA_REQUIRED" });
      }
      const row = await requestBreakGlass({
        auth,
        orgId: input.orgId,
        permission: input.permission as SecurityPermission,
        targetType: input.targetType,
        targetId: input.targetId,
        justification: input.justification,
        mfaVerified: serverMfa,
      });
      return jsonOk({ request: row }, 201);
    }
    const row = await approveBreakGlass({ auth, requestId: input.requestId, reason: input.reason });
    return jsonOk({ request: row });
  } catch (error) {
    return handleApiError(error);
  }
}
