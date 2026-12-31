import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

const schema = z.object({ projectId: z.string().min(1).max(160), planId: z.string().uuid() });

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:inspect:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { projectId, planId } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    const response = await studioEngineRequest(auth, {
      projectId,
      method: "POST",
      path: `/api/v1/agent/compose/${encodeURIComponent(planId)}/inspect`,
      raw: true,
    });
    if (!response.ok) {
      return Response.json({ error: "Draft unavailable." }, { status: response.status, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

