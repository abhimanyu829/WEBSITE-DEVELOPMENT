import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { getChangesetSummary, rejectChangeset } from "@/features/agent/changesets";

export const dynamic = "force-dynamic";
const schema = z.object({ note: z.string().trim().min(2).max(500) });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    await rejectChangeset({ auth, changesetId: id, note: input.note });
    return jsonOk({ summary: await getChangesetSummary(auth.orgId, id) });
  } catch (error) {
    return handleApiError(error);
  }
}
