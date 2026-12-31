import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

const schema = z.object({
  projectId: z.string().min(1).max(160),
  file_path: z.string().min(1).max(400),
  prefix: z.string().min(1).max(8000),
  suffix: z.string().max(2000).default(""),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:complete:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { projectId, ...body } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    const response = await studioEngineRequest(auth, {
      projectId,
      path: "/api/v1/agent/complete/context",
      method: "POST",
      body: { project_id: projectId, ...body },
      timeoutMs: 4000,
      signal: request.signal,
    });
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

