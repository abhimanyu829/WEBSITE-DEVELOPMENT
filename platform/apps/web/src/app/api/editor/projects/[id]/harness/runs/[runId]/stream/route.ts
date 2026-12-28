import { requireAuthContext } from "@/lib/auth";
import { AppError } from "@getlayers/shared";
import { handleApiError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createHarnessEventStream, getHarnessRunView } from "@/features/harness/service";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
type Ctx = { params: Promise<{ id: string; runId: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:runs:stream:read:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { runId } = await ctx.params;
    await getHarnessRunView(auth, runId);
    const url = new URL(request.url);
    const afterHeader = request.headers.get("last-event-id");
    const after = Number(url.searchParams.get("after") ?? afterHeader ?? 0);
    const stream = createHarnessEventStream(auth, runId, Number.isFinite(after) ? after : 0, request.signal);
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
