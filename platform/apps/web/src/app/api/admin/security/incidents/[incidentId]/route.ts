import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { getSecurityIncident, updateSecurityIncident } from "@/features/security/security";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum(["acknowledge", "investigate", "contain", "resolve", "false_positive", "reopen", "assign"]),
  reason: z.string().trim().min(2).max(500),
  assignedAdminId: z.string().trim().max(120).nullable().optional(),
  resolution: z.string().trim().max(1000).nullable().optional(),
  orgId: z.string().trim().max(120).nullable().optional(),
});
type Ctx = { params: Promise<{ incidentId: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.audit.read");
    const { incidentId } = await ctx.params;
    const url = new URL(request.url);
    const orgId = url.searchParams.get("orgId");
    if (!orgId) return jsonOk({ error: "orgId is required." }, 400);
    return jsonOk({ incident: await getSecurityIncident(orgId, incidentId) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { incidentId } = await ctx.params;
    const input = await readJson(request, schema);
    const incident = await updateSecurityIncident({
      auth,
      incidentId,
      action: input.action,
      reason: input.reason,
      assignedAdminId: input.assignedAdminId ?? null,
      resolution: input.resolution ?? null,
      orgId: input.orgId ?? null,
    });
    return jsonOk({ incident });
  } catch (error) {
    return handleApiError(error);
  }
}
