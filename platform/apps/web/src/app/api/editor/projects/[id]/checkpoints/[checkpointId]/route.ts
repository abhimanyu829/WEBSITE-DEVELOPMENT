import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getCheckpointDiff } from "@/features/editor-platform/checkpoints";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; checkpointId: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:checkpoints:diff:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id, checkpointId } = await ctx.params;
    return jsonOk(await getCheckpointDiff(auth, id, checkpointId));
  } catch (error) {
    return handleApiError(error);
  }
}
