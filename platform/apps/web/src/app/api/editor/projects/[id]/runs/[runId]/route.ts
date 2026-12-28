import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getRunStatus } from "@/features/editor-platform/runs";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; runId: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:runs:status:${auth.orgId}:${auth.userId}`, 240, 60_000);
    const { id, runId } = await ctx.params;
    const run = await getRunStatus(auth, id, runId);
    if (!run) return jsonOk({ run: null }, 404);
    return jsonOk({ run });
  } catch (error) {
    return handleApiError(error);
  }
}
