import { requireAuthContext } from "@/lib/auth";
import { AppError } from "@getlayers/shared";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getHarnessRunEvents } from "@/features/harness/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; runId: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:runs:events:${auth.orgId}:${auth.userId}`, 180, 60_000);
    const { runId } = await ctx.params;
    const after = Number(new URL(request.url).searchParams.get("after") ?? 0);
    const events = await getHarnessRunEvents(auth, runId, Number.isFinite(after) ? after : 0);
    return jsonOk({ events });
  } catch (error) {
    return handleApiError(error);
  }
}
