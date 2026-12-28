import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getProjectKnowledge, refreshProjectKnowledge, searchProjectKnowledge } from "@/features/editor-platform/knowledge";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:knowledge:read:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const q = url.searchParams.get("q");
    if (q && q.trim()) {
      const result = await searchProjectKnowledge(auth, id, q);
      return jsonOk(result);
    }
    const knowledge = await getProjectKnowledge(auth, id);
    return jsonOk({ knowledge });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:knowledge:refresh:${auth.orgId}:${auth.userId}`, 30, 60_000);
    void request;
    const { id } = await ctx.params;
    const knowledge = await refreshProjectKnowledge({ auth, projectId: id });
    return jsonOk({ knowledge });
  } catch (error) {
    return handleApiError(error);
  }
}
