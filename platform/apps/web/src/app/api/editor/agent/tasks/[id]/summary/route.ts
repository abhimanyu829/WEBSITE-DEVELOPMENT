import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getAgentTaskSummary } from "@/features/agent/tasks";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    return jsonOk({ summary: await getAgentTaskSummary(auth, id) });
  } catch (error) {
    return handleApiError(error);
  }
}
