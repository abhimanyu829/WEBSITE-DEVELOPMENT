import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { deleteAsset } from "@/features/editor-platform/assets";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; assetId: string }> };

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:assets:delete:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id, assetId } = await ctx.params;
    const asset = await deleteAsset(auth, id, assetId);
    return jsonOk({ asset });
  } catch (error) {
    return handleApiError(error);
  }
}
