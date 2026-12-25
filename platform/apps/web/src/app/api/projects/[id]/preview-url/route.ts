import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { createSignedPreviewUrl } from "@/lib/preview-token";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const signed = createSignedPreviewUrl(project.id, 900, { orgId: auth.orgId, userId: auth.userId });
    return jsonOk({ ...signed, projectId: project.id });
  } catch (error) {
    return handleApiError(error);
  }
}
