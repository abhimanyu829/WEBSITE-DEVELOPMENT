import { z } from "zod";
import { getStore } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireEditorProject } from "@/features/editor-platform/access";
import { createSignedPreviewUrl } from "@/lib/preview-token";
import { isStudioEngineConfigured, studioEngineJson } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const schema = z.object({ viewport: z.enum(["desktop", "tablet", "mobile"]).optional().default("desktop") }).optional();

function bffPreviewUrl(projectId: string, engineUrl: unknown): string {
  const raw = typeof engineUrl === "string" ? engineUrl : "";
  const queryIndex = raw.indexOf("?");
  const query = queryIndex >= 0 ? raw.slice(queryIndex) : "";
  return `/api/studio/preview/${encodeURIComponent(projectId)}/render${query}`;
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:engine-preview:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id } = await ctx.params;
    const { project } = await requireEditorProject(auth, id);
    const input = (await readJson(request, schema)) ?? { viewport: "desktop" as const };
    if (!isStudioEngineConfigured()) {
      const signed = createSignedPreviewUrl(project.id, 900, { orgId: auth.orgId, userId: auth.userId });
      return jsonOk({ configured: false, projectId: project.id, url: signed.url, signedPreview: signed, preview: { status: "ready", url: signed.url, viewport: input.viewport } });
    }
    const rows = await getStore().getProjectFiles(project.id);
    const files = Object.fromEntries(rows.filter((file) => !isSensitivePath(file.path)).map((file) => [file.path, file.content]));
    const result = await studioEngineJson<Record<string, unknown>>(auth, {
      path: `/api/v1/preview/${encodeURIComponent(project.id)}/session`,
      method: "POST",
      projectId: project.id,
      body: { viewport: input.viewport, files },
    });
    const url = bffPreviewUrl(project.id, result.url);
    const preview = result.preview && typeof result.preview === "object" ? { ...(result.preview as Record<string, unknown>), url } : { status: "ready", url };
    return jsonOk({ configured: true, ...result, url, preview });
  } catch (error) {
    return handleApiError(error);
  }
}
