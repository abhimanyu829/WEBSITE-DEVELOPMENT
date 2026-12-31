import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireEditorProject } from "@/features/editor-platform/access";
import { isStudioEngineConfigured, studioEngineJson } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:engine-workspace-health:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const { project } = await requireEditorProject(auth, id);
    if (!isStudioEngineConfigured()) return jsonOk({ configured: false, projectId: project.id, workspace: null });
    const result = await studioEngineJson<Record<string, unknown>>(auth, { path: `/api/v1/workspace/${encodeURIComponent(project.id)}/health`, projectId: project.id });
    return jsonOk({ configured: true, projectId: project.id, ...result });
  } catch (error) {
    return handleApiError(error);
  }
}
