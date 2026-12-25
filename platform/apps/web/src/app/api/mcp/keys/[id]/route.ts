import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    await getStore().revokeMcpApiKey(id, auth.orgId, auth.userId);
    return jsonOk({ revoked: true });
  } catch (error) {
    return handleApiError(error);
  }
}
