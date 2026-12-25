import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { rejectAgentTask } from "@/features/agent/tasks";

export const dynamic = "force-dynamic";
const schema = z.object({ note: z.string().trim().min(2).max(500) });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk({ task: await rejectAgentTask(auth, id, input.note) });
  } catch (error) {
    return handleApiError(error);
  }
}
