import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { approveAgentTask } from "@/features/agent/tasks";

export const dynamic = "force-dynamic";
const schema = z.object({ note: z.string().trim().max(500).nullable().optional() });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk({ task: await approveAgentTask(auth, id, input.note ?? null) });
  } catch (error) {
    return handleApiError(error);
  }
}
