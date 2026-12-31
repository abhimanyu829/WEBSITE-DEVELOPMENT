import { z } from "zod";
import { getStore } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireEditorProject } from "@/features/editor-platform/access";
import { isStudioEngineConfigured, studioEngineJson } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const schema = z.object({ files: z.record(z.string(), z.string()).optional(), templateVersionId: z.string().max(160).optional() }).optional();

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:engine-workspace-sync:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id } = await ctx.params;
    const { project } = await requireEditorProject(auth, id);
    if (!isStudioEngineConfigured()) return jsonOk({ configured: false, projectId: project.id });
    const input = (await readJson(request, schema)) ?? {};
    const rows = await getStore().getProjectFiles(project.id);
    const files = input.files ?? Object.fromEntries(rows.filter((file) => !isSensitivePath(file.path)).map((file) => [file.path, file.content]));
    const result = await studioEngineJson<Record<string, unknown>>(auth, {
      path: `/api/v1/workspace/${encodeURIComponent(project.id)}/sync`,
      method: "POST",
      projectId: project.id,
      body: { files, ...(input.templateVersionId ? { template_version_id: input.templateVersionId } : {}) },
    });
    return jsonOk({ configured: true, projectId: project.id, ...result });
  } catch (error) {
    return handleApiError(error);
  }
}
