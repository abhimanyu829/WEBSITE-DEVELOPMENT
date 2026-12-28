import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createSignedPreviewUrl } from "@/lib/preview-token";
import { getWorkspaceHealth, preparePreviewBinding } from "@/features/studio/workspace-service";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:preview-url:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    // Verify/auto-recover the project <-> sandbox binding before minting the signed URL.
    const binding = await preparePreviewBinding({ projectId: project.id, orgId: auth.orgId });
    const signed = createSignedPreviewUrl(project.id, 900, { orgId: auth.orgId, userId: auth.userId });
    const health = await getWorkspaceHealth({ projectId: project.id, orgId: auth.orgId, provisionIfMissing: false });
    return jsonOk({ ...signed, projectId: project.id, bindingRecovered: binding.recovered, workspace: health });
  } catch (error) {
    return handleApiError(error);
  }
}
