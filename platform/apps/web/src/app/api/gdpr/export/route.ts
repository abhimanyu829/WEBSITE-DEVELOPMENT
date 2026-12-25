import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { hasVerifiedServerMfa, isClerkConfigured, requireAuthContext } from "@/lib/auth";
import { handleApiError } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/** GDPR / DPDP data export: returns all workspace-scoped data as a JSON attachment. */
export async function GET(request: Request) {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    if (auth.role !== "owner" && auth.role !== "admin" && !auth.isPlatformAdmin) {
      throw new AppError("FORBIDDEN", "Only workspace owners or admins can export workspace data.", 403);
    }
    await enforceRateLimit(`gdpr:export:${auth.userId}`, 10, 60 * 60 * 1000, "Too many workspace export requests. Try again later.");
    if (isClerkConfigured() && !(await hasVerifiedServerMfa())) {
      throw new AppError("REAUTH_REQUIRED", "Strong authentication is required to export workspace data.", 403, { code: "MFA_REQUIRED" });
    }
    const store = getStore();
    const data = await store.exportOrgData(auth.orgId);
    await store.writeAudit({ org_id: auth.orgId, actor_user_id: auth.userId, action: "gdpr.export", resource_type: "organization", resource_id: auth.orgId, metadata: { requestId } });
    logEvent("info", "gdpr.export", { requestId, orgId: auth.orgId, userId: auth.userId });
    return new Response(JSON.stringify(data, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="abhihideveloper-export-${auth.orgId.slice(0, 8)}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
