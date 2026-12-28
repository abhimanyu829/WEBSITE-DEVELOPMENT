import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createHarnessEventStream, createHarnessRun, executeHarnessRun } from "@/features/harness/service";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  prompt: z.string().trim().min(2).max(8000),
  permissionMode: z.enum(["plan", "workspace_auto", "advanced"]).optional(),
  modelAdapter: z.enum(["builtin", "configured"]).optional(),
  threadId: z.string().trim().min(1).max(160).optional(),
  limits: z
    .object({
      maxTurns: z.number().int().min(1).max(24).optional(),
      maxToolCalls: z.number().int().min(1).max(100).optional(),
      maxDurationMs: z.number().int().min(5000).max(300000).optional(),
      maxCommandMs: z.number().int().min(1000).max(120000).optional(),
      maxRepairAttempts: z.number().int().min(0).max(4).optional(),
      maxSubagents: z.number().int().min(0).max(4).optional(),
    })
    .optional(),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:runs:stream:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const created = await createHarnessRun({
      auth,
      projectId: id,
      prompt: input.prompt,
      permissionMode: input.permissionMode ?? "workspace_auto",
      ...(input.modelAdapter ? { modelAdapter: input.modelAdapter } : {}),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.limits ? { limits: input.limits } : {}),
    });
    const runId = String(created.id);
    // Run continues independently of the SSE connection; reconnecting clients replay persisted events.
    void executeHarnessRun(runId, auth).catch(() => undefined);
    const stream = createHarnessEventStream(auth, runId, 0, request.signal);
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Harness-Run-Id": runId,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
