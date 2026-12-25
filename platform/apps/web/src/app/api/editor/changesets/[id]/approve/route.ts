import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { approveChangeset, getChangesetSummary } from "@/features/agent/changesets";

export const dynamic = "force-dynamic";
const schema = z.object({ note: z.string().trim().max(500).nullable().optional() });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const committed = await approveChangeset({ auth, changesetId: id, note: input.note ?? null });
    return jsonOk({ summary: await getChangesetSummary(auth.orgId, id), revisionId: committed.revisionId });
  } catch (error) {
    return handleApiError(error);
  }
}
