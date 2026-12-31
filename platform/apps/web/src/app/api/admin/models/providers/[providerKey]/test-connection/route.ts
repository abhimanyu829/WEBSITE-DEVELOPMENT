import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { testCustomProviderConnection } from "@/features/custom-providers/admin";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ providerKey: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireSecurityPermission("model.provider.manage");
    const { providerKey } = await ctx.params;
    let reason: string | undefined;
    try {
      const raw = (await request.json()) as { reason?: unknown };
      if (typeof raw?.reason === "string" && raw.reason.trim()) reason = raw.reason.trim().slice(0, 300);
    } catch {
      reason = undefined;
    }
    const result = await testCustomProviderConnection({
      actorUserId: auth.userId,
      providerKey,
      ...(reason ? { reason } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
