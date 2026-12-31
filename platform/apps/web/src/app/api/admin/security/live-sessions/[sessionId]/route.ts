import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { hasSecurityPermissionForAuth, getSessionInvestigation } from "@/features/security/security";
import { requireSecurityPermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ sessionId: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireSecurityPermission("security.session.inspect");
    const { sessionId } = await ctx.params;
    const url = new URL(request.url);
    const orgId = url.searchParams.get("orgId");
    const includeDetails = hasSecurityPermissionForAuth(auth, "project.change.inspect") || auth.isElevatedAdmin === true;
    const investigation = await getSessionInvestigation({ orgId: orgId || auth.orgId, sessionId, includeDetails });
    return jsonOk({ investigation });
  } catch (error) {
    return handleApiError(error);
  }
}
