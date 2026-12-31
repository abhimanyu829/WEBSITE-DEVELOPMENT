import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const maxDuration = 240;

const schema = z.object({
  projectId: z.string().min(1).max(160),
  planId: z.string().uuid().optional(),
  maxAttempts: z.number().int().min(0).max(3).default(3),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:repair:${auth.orgId}:${auth.userId}`, 20, 60_000);
    const { projectId, planId, maxAttempts } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    const response = await studioEngineRequest(auth, {
      projectId,
      method: "POST",
      path: "/api/v1/agent/compose/repair",
      timeoutMs: 210_000,
      raw: true,
      body: { project_id: projectId, plan_id: planId ?? null, max_attempts: maxAttempts },
    });
    if (!response.ok) {
      return Response.json({ error: "Repair unavailable." }, { status: response.status, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

