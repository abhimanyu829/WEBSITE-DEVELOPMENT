import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireEditorProject } from "@/features/editor-platform/access";
import { isStudioEngineConfigured, studioEngineJson } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const schema = z.object({
  command: z.union([z.string().min(1).max(400), z.array(z.string().min(1).max(200)).min(1).max(40)]),
  cwd: z.string().max(200).optional(),
  timeoutMs: z.number().int().min(1000).max(60_000).optional(),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:engine-terminal:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id } = await ctx.params;
    const { project } = await requireEditorProject(auth, id);
    if (!isStudioEngineConfigured()) return jsonOk({ configured: false, ok: false, error: "Studio engine terminal is not configured." }, 503);
    const input = await readJson(request, schema);
    const result = await studioEngineJson<Record<string, unknown>>(auth, {
      path: `/api/v1/terminal/${encodeURIComponent(project.id)}/run`,
      method: "POST",
      projectId: project.id,
      body: {
        command: input.command,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.timeoutMs ? { timeout_ms: input.timeoutMs } : {}),
      },
    });
    return jsonOk({ configured: true, ...result });
  } catch (error) {
    return handleApiError(error);
  }
}
