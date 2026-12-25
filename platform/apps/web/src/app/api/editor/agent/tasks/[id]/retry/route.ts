import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { retryAgentTask } from "@/features/agent/tasks";

export const dynamic = "force-dynamic";
const schema = z.object({ idempotencyKey: z.string().trim().min(1).max(160).optional() }).optional();
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema).catch(() => undefined);
    const task = await retryAgentTask(auth, id, input?.idempotencyKey ?? null);
    return jsonOk({ task }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
