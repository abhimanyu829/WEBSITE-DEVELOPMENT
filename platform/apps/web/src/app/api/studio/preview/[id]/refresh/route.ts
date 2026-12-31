import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireEditorProject } from "@/features/editor-platform/access";
import { isStudioEngineConfigured, studioEngineJson } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:engine-preview-refresh:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id } = await ctx.params;
    const { project } = await requireEditorProject(auth, id);
    if (!isStudioEngineConfigured()) return jsonOk({ configured: false, projectId: project.id, engine: "typescript-fallback" });
    const result = await studioEngineJson<Record<string, unknown>>(auth, {
      path: `/api/v1/preview/${encodeURIComponent(project.id)}/refresh`,
      method: "POST",
      projectId: project.id,
    });
    const rawUrl = typeof result.url === "string" ? result.url : "";
    const queryIndex = rawUrl.indexOf("?");
    const url = `/api/studio/preview/${encodeURIComponent(project.id)}/render${queryIndex >= 0 ? rawUrl.slice(queryIndex) : ""}`;
    const preview = result.preview && typeof result.preview === "object" ? { ...(result.preview as Record<string, unknown>), url } : { status: "ready", url };
    return jsonOk({ configured: true, ...result, url, preview });
  } catch (error) {
    return handleApiError(error);
  }
}
