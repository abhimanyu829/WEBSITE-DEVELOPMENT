import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { AppError } from "@getlayers/shared";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { decideHarnessApproval } from "@/features/harness/service";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
type Ctx = { params: Promise<{ id: string; runId: string }> };

const schema = z.object({
  approvalId: z.string().trim().min(1).max(160).optional(),
  toolCallId: z.string().trim().min(1).max(160).optional(),
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().trim().max(500).optional(),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:runs:approve:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { runId } = await ctx.params;
    const input = await readJson(request, schema);
    const run = await decideHarnessApproval({
      auth,
      runId,
      decision: input.decision,
      ...(input.approvalId ? { approvalId: input.approvalId } : {}),
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    });
    return jsonOk({ run });
  } catch (error) {
    return handleApiError(error);
  }
}
