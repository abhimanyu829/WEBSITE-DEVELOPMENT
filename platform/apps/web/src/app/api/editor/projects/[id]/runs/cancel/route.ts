import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requestRunCancellation } from "@/features/editor-platform/locks";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  runId: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  reason: z.string().trim().max(300).optional(),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:runs:cancel:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    if (!input.runId && !input.idempotencyKey) throw new AppError("VALIDATION_ERROR", "runId or idempotencyKey is required.", 400);
    const result = await requestRunCancellation({
      auth,
      projectId: id,
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
      ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
