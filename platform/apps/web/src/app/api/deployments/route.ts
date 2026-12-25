import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { listDeploymentHistory, listDeploymentProvidersAndPools, orchestrateDeployment } from "@/features/deployments/orchestrator";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  projectId: z.string().trim().min(1).max(120),
  provider: z.enum(["local", "vercel"]).nullable().optional(),
  framework: z.string().trim().max(40).nullable().optional(),
  environment: z.string().trim().max(30).nullable().optional(),
  targetId: z.string().trim().max(120).nullable().optional(),
  idempotencyKey: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    const [options, history] = await Promise.all([
      listDeploymentProvidersAndPools(auth.orgId),
      listDeploymentHistory(auth.orgId, projectId),
    ]);
    return jsonOk({ ...options, ...history });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`deployments:create:${auth.orgId}`, 20, 60_000);
    const input = await readJson(request, schema);
    const result = await orchestrateDeployment({
      auth,
      projectId: input.projectId,
      ...(input.provider !== undefined ? { provider: input.provider } : {}),
      ...(input.framework !== undefined ? { framework: input.framework } : {}),
      ...(input.environment !== undefined ? { environment: input.environment } : {}),
      ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
      ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    });
    return jsonOk(result, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
