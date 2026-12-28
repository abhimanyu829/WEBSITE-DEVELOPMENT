import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { rollbackProject } from "@/lib/services/deploy";

export const dynamic = "force-dynamic";

const schema = z.object({ deploymentId: z.string().min(1) });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:rollback:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const { deploymentId } = await readJson(request, schema);
    const result = await rollbackProject({ auth, projectId: id, deploymentId });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
