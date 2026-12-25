import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { rollbackChangeset } from "@/features/agent/changesets";

export const dynamic = "force-dynamic";
const schema = z.object({ reason: z.string().trim().min(4).max(300) });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const result = await rollbackChangeset({ auth, changesetId: id, reason: input.reason });
    return jsonOk({ summary: result.summary }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
