import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const maxDuration = 120;

const contentFileSchema = z.object({
  name: z.string().min(1).max(160),
  content: z.string().max(262_144),
});

const schema = z.object({
  projectId: z.string().min(1).max(160),
  imageBase64: z.string().min(16).max(12_000_000),
  currentScreenshotBase64: z.string().max(12_000_000).optional(),
  prompt: z.string().max(2000).default(""),
  applyHeader: z.boolean().default(true),
  applyBackground: z.boolean().default(true),
  applyAccent: z.boolean().default(true),
  level: z.number().int().min(1).max(5).default(3),
  useLlm: z.boolean().default(true),
  contentFiles: z.array(contentFileSchema).max(8).default([]),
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
      path: "/api/v1/agent/vision/apply",
      timeoutMs: 90_000,
      raw: true,
      body: {
        project_id: body.projectId,
        image_base64: body.imageBase64,
        current_screenshot_base64: body.currentScreenshotBase64 ?? null,
        prompt: body.prompt,
        apply_header: body.applyHeader,
        apply_background: body.applyBackground,
        apply_accent: body.applyAccent,
        autonomy_level: body.level,
        use_llm: body.useLlm,
        content_files: body.contentFiles,
      },
    });
    if (!response.ok) {
      const { detail } = await response.json().catch(() => ({}));
      return Response.json(
        { error: typeof detail === "string" ? detail : "Image apply unavailable." },
        { status: response.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

