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
    // Mint the signed opaque-origin preview URL immediately — /preview/[id]
    // renders directly from canonical DB files without blocking on remote sandbox.
    const signed = createSignedPreviewUrl(project.id, 900, { orgId: auth.orgId, userId: auth.userId });
    const health = await getWorkspaceHealth({ projectId: project.id, orgId: auth.orgId, provisionIfMissing: false }).catch(() => ({
      sandbox: "recovering" as const,
      preview: "ready" as const,
      bindingId: null,
      providerKey: null,
      lastHealthCheckAt: null,
      expiresAt: null,
      errorCode: null,
      retryable: true,
    }));
    // Kick off binding recovery only in the background (never blocks preview load).
    void preparePreviewBinding({ projectId: project.id, orgId: auth.orgId }).catch(() => undefined);
    return jsonOk({ ...signed, projectId: project.id, bindingRecovered: false, workspace: health });
  } catch (error) {
    return handleApiError(error);
  }
}
