import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createCheckpoint, listCheckpoints } from "@/features/editor-platform/checkpoints";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const checkpointSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  runId: z.string().trim().min(1).max(160).nullable().optional(),
});

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:checkpoints:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const limitRaw = Number(url.searchParams.get("limit") ?? 20);
    const checkpoints = await listCheckpoints(auth, id, Number.isFinite(limitRaw) ? limitRaw : 20);
    return jsonOk({ checkpoints });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:checkpoints:create:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, checkpointSchema);
    const checkpoint = await createCheckpoint({
      auth,
      projectId: id,
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
      metadata: { manual: true },
    });
    return jsonOk({ checkpoint }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
