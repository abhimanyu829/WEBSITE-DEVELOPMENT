import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { enforceRateLimit } from "@/lib/rate-limit";
import { handleApiError, readJson } from "@/lib/http";

const schema = z.object({ projectId: z.string().min(1).max(160), errorId: z.string().uuid(), action: z.enum(["explain", "fix"]) });
export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:diagnostic:${auth.orgId}:${auth.userId}`, 20, 60000);
    const { projectId, errorId, action } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    const response = await studioEngineRequest(auth, { projectId, path: `/api/v1/agent/${action}-error`, method: "POST",
      body: { project_id: projectId, error_id: errorId } });
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return handleApiError(error); }
}