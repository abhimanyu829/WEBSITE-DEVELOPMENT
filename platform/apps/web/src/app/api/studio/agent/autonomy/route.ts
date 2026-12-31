import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { enforceRateLimit } from "@/lib/rate-limit";
import { handleApiError, readJson } from "@/lib/http";

const schema = z.object({ projectId: z.string().min(1).max(160), level: z.number().int().min(1).max(5).optional() });
export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:policy:${auth.orgId}:${auth.userId}`, 60, 60000);
    const { projectId, level } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    if (level !== undefined && !auth.isPlatformAdmin && !["owner", "admin"].includes(auth.role)) return Response.json({}, { status: 403 });
    const response = await studioEngineRequest(auth, { projectId, path: "/api/v1/workspace/autonomy", method: "POST", body: { project_id: projectId, level } });
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return handleApiError(error); }
}