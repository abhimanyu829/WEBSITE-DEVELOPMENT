import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { drainDeploymentServer } from "@/features/production-upgrade/servers";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ serverId: string }> };
const schema = z.object({
  drain: z.boolean().optional(),
  reason: z.string().trim().min(4).max(400),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("deployment.server.drain");
    const elevated = await requireElevatedAdmin();
    const { serverId } = await ctx.params;
    const input = await readJson(request, schema);
    const result = await drainDeploymentServer({ actorUserId: elevated.userId, serverId, drain: input.drain !== false, reason: input.reason });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
