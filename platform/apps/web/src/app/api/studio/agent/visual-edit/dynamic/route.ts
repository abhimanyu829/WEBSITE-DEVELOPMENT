import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

const schema = z.object({
  projectId: z.string().min(1).max(160),
  prompt: z.string().min(2).max(2000),
  tag: z.enum(["button", "a", "h1", "h2", "h3", "p", "span", "div", "section"]),
  text: z.string().min(1).max(200),
  sourceRef: z.string().max(420).optional(),
  level: z.number().int().min(1).max(5).default(3),
  useLlm: z.boolean().default(true),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { projectId, prompt, tag, text, sourceRef, level, useLlm } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    const response = await studioEngineRequest(auth, {
      projectId,
      method: "POST",
      path: "/api/v1/agent/visual-edit/dynamic",
      raw: true,
      body: {
        project_id: projectId,
        prompt,
        tag,
        text,
        source_ref: sourceRef ?? null,
        autonomy_level: level,
        use_llm: useLlm,
      },
    });
    if (!response.ok) {
      const { detail } = await response.json().catch(() => ({}));
      return Response.json(
        { error: typeof detail === "string" ? detail : "Dynamic visual edit failed." },
        { status: response.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

