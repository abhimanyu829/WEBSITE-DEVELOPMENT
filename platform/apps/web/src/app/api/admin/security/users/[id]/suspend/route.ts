import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { executeEmergencyAction, resumeAccount } from "@/features/security/emergency";

export const dynamic = "force-dynamic";
const schema = z.object({ reason: z.string().trim().min(4).max(300), orgId: z.string().trim().max(120).nullable().optional() });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const result = await executeEmergencyAction(auth, { action: "suspend_account", userId: id, orgId: input.orgId ?? null, reason: input.reason });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const reason = url.searchParams.get("reason") ?? "";
    const orgId = url.searchParams.get("orgId");
    return jsonOk(await resumeAccount({ auth, userId: id, orgId, reason }));
  } catch (error) {
    return handleApiError(error);
  }
}
