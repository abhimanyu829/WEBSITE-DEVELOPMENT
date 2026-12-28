import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { terminateHarnessProcess } from "@/features/harness/local-runtime";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; processId: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:processes:terminate:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id, processId } = await ctx.params;
    const result = await terminateHarnessProcess(auth, id, processId);
    return jsonOk({ result });
  } catch (error) {
    return handleApiError(error);
  }
}
