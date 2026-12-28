import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { listHarnessSubagents, runHarnessSubagent, SUBAGENT_ROLES } from "@/features/harness/subagents";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  role: z.enum(SUBAGENT_ROLES as [string, ...string[]]),
  task: z.string().trim().min(3).max(4000),
  parentRunId: z.string().trim().min(1).max(160).nullable().optional(),
  plan: z
    .array(z.object({ tool: z.string().min(1).max(120), args: z.record(z.string(), z.unknown()).optional() }))
    .max(12)
    .optional(),
});

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:subagents:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const parentRunId = new URL(request.url).searchParams.get("parentRunId");
    const subagents = await listHarnessSubagents({ auth, projectId: id, parentRunId });
    return jsonOk({ subagents });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:subagents:run:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const subagent = await runHarnessSubagent({
      auth,
      projectId: id,
      role: input.role,
      task: input.task,
      ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
      ...(input.plan ? { plan: input.plan.map((entry) => ({ tool: entry.tool, args: entry.args ?? {} })) } : {}),
    });
    return jsonOk({ subagent }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
