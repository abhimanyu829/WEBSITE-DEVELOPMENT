import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireEditorProject } from "@/features/editor-platform/access";
import { isStudioEngineConfigured, studioEngineJson } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const { project } = await requireEditorProject(auth, id);
    if (!isStudioEngineConfigured()) return jsonOk({ configured: false, projectId: project.id, status: "cancelled" });
    const result = await studioEngineJson<Record<string, unknown>>(auth, {
      path: `/api/v1/terminal/${encodeURIComponent(project.id)}/cancel`,
      method: "POST",
      projectId: project.id,
    });
    return jsonOk({ configured: true, ...result });
  } catch (error) {
    return handleApiError(error);
  }
}
