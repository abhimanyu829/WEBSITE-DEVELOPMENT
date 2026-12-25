import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listDeploymentLogs } from "@/features/deployments/orchestrator";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const result = await listDeploymentLogs(auth.orgId, id);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
