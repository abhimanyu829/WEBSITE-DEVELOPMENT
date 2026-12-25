import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { hasVerifiedServerMfa, isClerkConfigured, requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({ confirm: z.literal("DELETE MY WORKSPACE") });

/**
 * GDPR / DPDP erasure: removes workspace-scoped rows (projects, files, chats,
 * deployments, MCP keys, billing/usage rows, audit rows) and the workspace
 * itself. Keeps a platform-level audit entry under org_id = null. The Clerk
 * user/org record must be deleted separately from the Clerk dashboard.
 */
export async function POST(request: Request) {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    if (auth.role !== "owner" && !auth.isPlatformAdmin) {
      throw new AppError("FORBIDDEN", "Only the workspace owner can delete the workspace.", 403);
    }
    await enforceRateLimit(`gdpr:delete:${auth.userId}`, 3, 60 * 60 * 1000, "Too many workspace deletion attempts. Try again later.");
    if (isClerkConfigured() && !(await hasVerifiedServerMfa())) {
      throw new AppError("REAUTH_REQUIRED", "Strong authentication is required to delete the workspace.", 403, { code: "MFA_REQUIRED" });
    }
    await readJson(request, schema);
    const store = getStore();
    const result = await store.deleteOrgData(auth.orgId);
    await store.writeAudit({ org_id: null, actor_user_id: null, action: "gdpr.workspace_deleted", resource_type: "organization", resource_id: auth.orgId, metadata: { requestId, deleted: result.deleted, deletedBy: auth.userId } });
    logEvent("warn", "gdpr.workspace_deleted", { requestId, orgId: auth.orgId, userId: auth.userId });
    return jsonOk({ deleted: true, orgId: auth.orgId, counts: result.deleted });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
