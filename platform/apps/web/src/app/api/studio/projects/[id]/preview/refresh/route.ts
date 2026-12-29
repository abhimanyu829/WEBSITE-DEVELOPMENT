import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { refreshWorkspacePreview } from "@/features/editor-platform/preview";
import { getWorkspaceHealth } from "@/features/studio/workspace-service";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:preview-refresh:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const result = await refreshWorkspacePreview({ auth, projectId: id });
    const health = await getWorkspaceHealth({ projectId: id, orgId: auth.orgId, provisionIfMissing: false });
    return jsonOk({
      projectId: result.projectId,
      refreshedAt: result.refreshedAt,
      previewUrl: result.previewUrl,
      recovered: result.recovered,
      signedPreview: result.signedPreview,
      workspace: health,
      health: result.health,
      versionConfirmed: result.versionConfirmed,
      projectVersion: result.projectVersion,
      syncedFiles: result.syncedFiles,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
