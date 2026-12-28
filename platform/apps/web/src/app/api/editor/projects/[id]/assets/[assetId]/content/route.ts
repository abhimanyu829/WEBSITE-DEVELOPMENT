import { requireAuthContext } from "@/lib/auth";
import { handleApiError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getAssetContent } from "@/features/editor-platform/assets";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; assetId: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:assets:content:${auth.orgId}:${auth.userId}`, 240, 60_000);
    const { id, assetId } = await ctx.params;
    const result = await getAssetContent(auth, id, assetId);
    return new Response(Buffer.from(result.bytes), { status: 200, headers: result.headers });
  } catch (error) {
    return handleApiError(error);
  }
}
