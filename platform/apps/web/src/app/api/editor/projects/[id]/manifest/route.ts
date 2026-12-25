import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getProjectManifestSummary } from "@/features/agent/manifest";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    return jsonOk({ manifest: await getProjectManifestSummary(auth.orgId, id) });
  } catch (error) {
    return handleApiError(error);
  }
}
