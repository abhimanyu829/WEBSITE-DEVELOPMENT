import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { fetchCustomProviderModels, getCustomProviderAdmin } from "@/features/custom-providers/admin";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ providerKey: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("model.provider.manage");
    const { providerKey } = await ctx.params;
    const detail = await getCustomProviderAdmin(providerKey);
    return jsonOk({ providerKey, models: detail.models });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(_request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireSecurityPermission("model.provider.manage");
    const { providerKey } = await ctx.params;
    const result = await fetchCustomProviderModels({ actorUserId: auth.userId, providerKey });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
