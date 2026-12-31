import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

const schema = z.object({ projectId: z.string().min(1).max(160), prompt: z.string().min(2).max(8000).refine(s => s.trim().length >= 2),
  suggestOnly: z.boolean().default(false),
  level: z.number().int().min(1).max(5).default(3),
  element: z.object({ tag: z.enum(["button", "a", "h1", "h2", "h3", "p", "span"]), text: z.string().min(1).max(200), source_ref: z.string().max(420).optional() }).optional(),
  selection: z.object({ file_path: z.string().min(1).max(400), line_start: z.number().int().positive(),
    line_end: z.number().int().positive(), current_content: z.string().max(12000) }).optional() });

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000, "Please wait before trying again.");
    const { projectId, prompt, selection, suggestOnly, element, level } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    const response = await studioEngineRequest(auth, {
      projectId, method: "POST", path: element ? "/api/v1/agent/visual-edit" : selection ? "/api/v1/agent/inline-edit" : "/api/v1/agent/compose",
      raw: true, body: { project_id: projectId, prompt, ...selection, ...element, autonomy_level: suggestOnly ? 1 : level },
    });
    if (!response.ok) {
      const { detail } = await response.json().catch(() => ({}));
      const error = typeof detail === "string" && /^Step \d+:/.test(detail) ? detail :
        response.status === 409 ? "Source changed. Reload and select the lines again." :
        response.status === 404 ? "Workspace not synced. Reload the project." :
        response.status === 422 ? "No safe match. Try @file:path or select the exact lines in Source." : "Preview unavailable. Please retry.";
      return Response.json({ error }, { status: response.status });
    }
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}