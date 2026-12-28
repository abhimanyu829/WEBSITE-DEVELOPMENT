import { requireAuthContext } from "@/lib/auth";
import { AppError } from "@getlayers/shared";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { resumeHarnessRun, getHarnessRunView } from "@/features/harness/service";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
type Ctx = { params: Promise<{ id: string; runId: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:runs:resume:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id, runId } = await ctx.params;
    const existing = await getHarnessRunView(auth, runId);
    if (existing.projectId !== id) throw new AppError("NOT_FOUND", "Harness run not found.", 404);
    const run = await resumeHarnessRun(auth, runId);
    return jsonOk({ run });
  } catch (error) {
    return handleApiError(error);
  }
}
