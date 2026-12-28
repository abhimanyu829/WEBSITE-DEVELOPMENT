import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { listRunRequirements } from "@/features/editor-platform/requirements";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:requirements:read:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const runId = new URL(request.url).searchParams.get("runId");
    const requirements = await listRunRequirements(auth, id, runId);
    return jsonOk({ requirements });
  } catch (error) {
    return handleApiError(error);
  }
}
