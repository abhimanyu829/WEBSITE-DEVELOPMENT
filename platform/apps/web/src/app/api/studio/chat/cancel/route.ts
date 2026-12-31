import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireEditorProject } from "@/features/editor-platform/access";
import { isStudioEngineConfigured, studioEngineJson } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

const schema = z.object({
  projectId: z.string().trim().min(1).max(160),
  taskId: z.string().trim().min(1).max(160),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const { project } = await requireEditorProject(auth, input.projectId);
    if (!isStudioEngineConfigured()) return jsonOk({ cancel_requested: false, engine: false, projectId: project.id });
    const result = await studioEngineJson<Record<string, unknown>>(auth, {
      path: `/api/v1/agent/task/${encodeURIComponent(input.taskId)}/cancel`,
      method: "POST",
      projectId: project.id,
    });
    return jsonOk({ ...result, engine: true, projectId: project.id });
  } catch (error) {
    return handleApiError(error);
  }
}
