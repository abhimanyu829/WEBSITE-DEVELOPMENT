import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { rollbackCheckpoint, syncHistory } from "@/features/editor-platform/checkpoints";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; checkpointId: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:checkpoints:rollback:${auth.orgId}:${auth.userId}`, 20, 60_000);
    const { id, checkpointId } = await ctx.params;
    const result = await rollbackCheckpoint(auth, id, checkpointId);
    return jsonOk({ ...result, synced: await syncHistory(auth, id) });
  } catch (error) {
    return handleApiError(error);
  }
}
