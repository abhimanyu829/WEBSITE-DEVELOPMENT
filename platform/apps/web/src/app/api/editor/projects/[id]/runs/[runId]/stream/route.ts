import { requireAuthContext } from "@/lib/auth";
import { handleApiError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createRunEventStream, getRunStatus } from "@/features/editor-platform/runs";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
type Ctx = { params: Promise<{ id: string; runId: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:runs:stream:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id, runId } = await ctx.params;
    const run = await getRunStatus(auth, id, runId);
    if (!run) return Response.json({ error: { code: "NOT_FOUND", message: "Run not found." } }, { status: 404 });
    const stream = createRunEventStream(auth, id, run.runId, request.signal);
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
