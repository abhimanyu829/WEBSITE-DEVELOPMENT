import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createSignedPreviewUrl } from "@/lib/preview-token";
import { getWorkspaceHealth, preparePreviewBinding, syncProjectSandbox } from "@/features/studio/workspace-service";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:preview-refresh:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const synced = await syncProjectSandbox({ projectId: project.id, orgId: auth.orgId });
    const binding = await preparePreviewBinding({ projectId: project.id, orgId: auth.orgId });
    const signed = createSignedPreviewUrl(project.id, 900, { orgId: auth.orgId, userId: auth.userId });
    const health = await getWorkspaceHealth({ projectId: project.id, orgId: auth.orgId, provisionIfMissing: false });
    await store.writeAudit({
      org_id: auth.orgId,
      actor_user_id: auth.userId,
      action: "studio.preview.refreshed",
      resource_type: "project",
      resource_id: project.id,
      metadata: { recovered: synced.recovered || binding.recovered, sandboxId: binding.sandboxId, syncedFiles: synced.syncedFiles },
    });
    return jsonOk({
      projectId: project.id,
      refreshedAt: new Date().toISOString(),
      previewUrl: binding.previewUrl,
      recovered: synced.recovered || binding.recovered,
      signedPreview: signed,
      workspace: health,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
