import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { acquireWorkspaceLock, listWorkspaceLocks } from "@/features/editor-platform/locks";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const lockSchema = z.object({
  lockKey: z.string().trim().min(1).max(80).optional(),
  taskType: z.string().trim().min(1).max(60).optional(),
  runId: z.string().trim().min(1).max(160).nullable().optional(),
  ttlSeconds: z.number().int().min(10).max(1800).optional(),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:locks:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    return jsonOk({ locks: await listWorkspaceLocks(auth, id) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:locks:acquire:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, lockSchema);
    const lock = await acquireWorkspaceLock({
      auth,
      projectId: id,
      ...(input.lockKey !== undefined ? { lockKey: input.lockKey } : {}),
      ...(input.taskType !== undefined ? { taskType: input.taskType } : {}),
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
      ...(input.ttlSeconds !== undefined ? { ttlSeconds: input.ttlSeconds } : {}),
    });
    return jsonOk({ lock }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
