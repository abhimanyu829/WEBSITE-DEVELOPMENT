import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireElevatedAdmin } from "@/lib/auth";
import { requireSecurityPermission } from "@/features/security/guard";
import { runAdapterHealth } from "@/features/production-upgrade/sandbox-adapters";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ key: string }> };
const optionalSchema = z.object({ reason: z.string().trim().min(4).max(400).optional() }).optional();

export async function POST(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const actor = await requireSecurityPermission("deployment.sandbox.adapter.manage");
    const elevated = await requireElevatedAdmin();
    const { key } = await ctx.params;
    let reason: string | undefined;
    try {
      const raw: unknown = await request.json();
      const parsed = optionalSchema.safeParse(raw);
      if (parsed.success && parsed.data?.reason) reason = parsed.data.reason;
    } catch {
      reason = undefined;
    }
    const result = await runAdapterHealth({
      actorUserId: elevated.userId ?? actor.userId,
      adapterKey: key,
      reason: reason ?? "manual health check",
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
