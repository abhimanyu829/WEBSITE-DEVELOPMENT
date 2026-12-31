import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const maxDuration = 300;

const schema = z.object({
  projectId: z.string().min(1).max(160),
  prompt: z.string().min(2).max(8000).refine((s) => s.trim().length >= 2),
  level: z.number().int().min(1).max(5).default(3),
  conversationId: z.string().max(160).optional(),
  integrateTemplate: z.boolean().default(false),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) }))
    .max(40)
    .default([]),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000, "Please wait before trying again.");
    const { projectId, prompt, level, conversationId, integrateTemplate, history } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    const response = await studioEngineRequest(auth, {
      projectId,
      method: "POST",
      path: integrateTemplate ? "/api/v1/agent/compose/integrate-template" : "/api/v1/agent/compose/smart",
      timeoutMs: 240_000,
      raw: true,
      body: {
        project_id: projectId,
        prompt,
        autonomy_level: level,
        conversation_id: conversationId ?? null,
        integrate_template: integrateTemplate,
        history,
      },
    });
    if (!response.ok) {
      const { detail } = await response.json().catch(() => ({}));
      return Response.json(
        { error: typeof detail === "string" ? detail : "Smart compose preview unavailable." },
        { status: response.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

