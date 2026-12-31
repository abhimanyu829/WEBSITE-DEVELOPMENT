import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { adminChangeSubdomain } from "@/features/production-upgrade/subdomains";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  newSubdomain: z.string().trim().min(1).max(63),
  reason: z.string().trim().min(4).max(400),
  breakGlassRequestId: z.string().trim().min(1).max(120).nullable().optional(),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("domains.subdomain.manage");
    const elevated = await requireElevatedAdmin();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const result = await adminChangeSubdomain({
      actorUserId: elevated.userId,
      id,
      newSubdomain: input.newSubdomain,
      reason: input.reason,
      ...(input.breakGlassRequestId !== undefined ? { breakGlassRequestId: input.breakGlassRequestId } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
