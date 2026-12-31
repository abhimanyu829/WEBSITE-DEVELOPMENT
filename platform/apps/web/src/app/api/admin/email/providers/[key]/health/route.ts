import { requireAdminTotpSession } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { checkEmailProviderHealthAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ key: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.provider.manage");
    const { key } = await ctx.params;
    return jsonOk(await checkEmailProviderHealthAdmin({ auth, providerKey: key }));
  } catch (error) {
    return handleApiError(error);
  }
}
