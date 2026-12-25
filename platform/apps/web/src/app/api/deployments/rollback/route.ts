import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { rollbackToRevision } from "@/features/deployments/orchestrator";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  projectId: z.string().trim().min(1).max(120),
  targetDeploymentId: z.string().trim().min(1).max(120),
  reason: z.string().trim().max(500).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`deployments:rollback:${auth.orgId}`, 20, 60_000);
    const input = await readJson(request, schema);
    const result = await rollbackToRevision({
      auth,
      projectId: input.projectId,
      targetDeploymentId: input.targetDeploymentId,
      reason: input.reason ?? null,
    });
    return jsonOk(result, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
