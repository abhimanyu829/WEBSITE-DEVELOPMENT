import { deployRequestSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { deployProject } from "@/lib/services/deploy";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`deploy:${auth.orgId}:${auth.userId}`, 20, 60_000, "Too many deploy requests. Wait a moment and try again.");
    const { id } = await ctx.params;
    const input = await readJson(request, deployRequestSchema);
    const result = await deployProject({ auth, projectId: id, provider: input.provider, idempotencyKey: input.idempotencyKey });
    logEvent("info", "deployment.ready", { requestId, orgId: auth.orgId, userId: auth.userId, projectId: id, deploymentId: result.deployment.id });
    return jsonOk({ deployment: result.deployment, project: result.project, idempotent: result.idempotent });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
