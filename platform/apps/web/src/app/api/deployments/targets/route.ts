import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createDeploymentTarget, listDeploymentProvidersAndPools } from "@/features/deployments/orchestrator";

export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  providerId: z.string().trim().max(120).nullable().optional(),
  poolId: z.string().trim().max(120).nullable().optional(),
  type: z.string().trim().max(60).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const options = await listDeploymentProvidersAndPools(auth.orgId);
    return jsonOk({ targets: options.targets });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const target = await createDeploymentTarget({
      orgId: auth.orgId,
      userId: auth.userId,
      name: input.name,
      ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
      ...(input.poolId !== undefined ? { poolId: input.poolId } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.config !== undefined ? { config: input.config } : {}),
    });
    return jsonOk({ target }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
