import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { cancelAgentTask } from "@/features/agent/tasks";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    return jsonOk({ task: await cancelAgentTask(auth, id) });
  } catch (error) {
    return handleApiError(error);
  }
}
