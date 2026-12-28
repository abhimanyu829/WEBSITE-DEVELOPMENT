import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { runWorkspaceQuery } from "@/features/editor-platform/database";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const querySchema = z.object({
  sql: z.string().min(1).max(20_000),
  params: z.array(z.union([z.string().max(2000), z.number(), z.null()])).max(40).optional(),
  maxRows: z.number().int().min(1).max(200).optional(),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:database:query:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, querySchema);
    const result = await runWorkspaceQuery({
      auth,
      projectId: id,
      sql: input.sql,
      ...(input.params !== undefined ? { params: input.params } : {}),
      ...(input.maxRows !== undefined ? { maxRows: input.maxRows } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
