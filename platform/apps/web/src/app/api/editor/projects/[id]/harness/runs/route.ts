import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { launchHarnessRun, listHarnessRuns } from "@/features/harness/service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
type Ctx = { params: Promise<{ id: string }> };

const limitsSchema = z
  .object({
    maxTurns: z.number().int().min(1).max(24).optional(),
    maxToolCalls: z.number().int().min(1).max(100).optional(),
    maxDurationMs: z.number().int().min(5000).max(300000).optional(),
    maxCommandMs: z.number().int().min(1000).max(120000).optional(),
    maxRepairAttempts: z.number().int().min(0).max(4).optional(),
    maxSubagents: z.number().int().min(0).max(4).optional(),
  })
  .optional();

const createSchema = z.object({
  prompt: z.string().trim().min(2).max(8000),
  permissionMode: z.enum(["plan", "workspace_auto", "advanced"]).optional(),
  modelAdapter: z.enum(["builtin", "configured"]).optional(),
  threadId: z.string().trim().min(1).max(160).optional(),
  limits: limitsSchema,
});

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:runs:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const threadId = new URL(request.url).searchParams.get("threadId");
    return jsonOk({ runs: await listHarnessRuns(auth, id, threadId) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:runs:create:${auth.orgId}:${auth.userId}`, 30, 60_000, "Too many harness runs. Wait a moment and try again.");
    const { id } = await ctx.params;
    const input = await readJson(request, createSchema);
    const run = await launchHarnessRun({
      auth,
      projectId: id,
      prompt: input.prompt,
      permissionMode: input.permissionMode ?? "workspace_auto",
      ...(input.modelAdapter ? { modelAdapter: input.modelAdapter } : {}),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.limits ? { limits: input.limits } : {}),
    });
    return jsonOk({ run }, 202);
  } catch (error) {
    return handleApiError(error);
  }
}
