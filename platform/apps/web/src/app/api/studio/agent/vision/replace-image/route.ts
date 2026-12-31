import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const maxDuration = 120;

const schema = z.object({
  projectId: z.string().min(1).max(160),
  targetSrc: z.string().min(1).max(1000),
  replacementImageBase64: z.string().max(12_000_000).optional(),
  prompt: z.string().max(2000).default(""),
  level: z.number().int().min(1).max(5).default(3),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000, "Please wait before trying again.");
    const body = await readJson(request, schema);
    await requireEditorProject(auth, body.projectId);
    const response = await studioEngineRequest(auth, {
      projectId: body.projectId,
      method: "POST",
      path: "/api/v1/agent/vision/replace-image",
      timeoutMs: 90_000,
      raw: true,
      body: {
        project_id: body.projectId,
        target_src: body.targetSrc,
        replacement_image_base64: body.replacementImageBase64 ?? null,
        prompt: body.prompt,
        autonomy_level: body.level,
      },
    });
    if (!response.ok) {
      const { detail } = await response.json().catch(() => ({}));
      return Response.json(
        { error: typeof detail === "string" ? detail : "Image replacement unavailable." },
        { status: response.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

