import { z } from "zod";
import { getStore } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({ versionId: z.string().min(1), path: z.string().optional() });
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:versions:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const url = new URL(_request.url);
    const path = url.searchParams.get("path") ?? undefined;
    const versions = (await store.listFileVersions(project.id, path ?? undefined)).filter((v) => !isSensitivePath(v.path));
    return jsonOk({ versions: versions.slice(0, 60).map((v) => ({ id: v.id, path: v.path, version: v.version, bytes: v.content.length, created_by_ai: v.created_by_ai, prompt_message_id: v.prompt_message_id, created_by: v.created_by, created_at: v.created_at })) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:restore:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const { versionId } = await readJson(request, schema);
    const store = getStore();
    const saved = await store.restoreFileVersion({ orgId: auth.orgId, projectId: id, versionId, userId: auth.userId });
    const files = (await store.getProjectFiles(id)).filter((f) => !isSensitivePath(f.path));
    const safeFiles = files.map((file) => ({ path: file.path, content: file.content }));
    try {
      const { syncProjectSandbox, indexProjectCode } = await import("@/features/studio/workspace-service");
      await syncProjectSandbox({ projectId: id, orgId: auth.orgId, files: safeFiles }).catch(() => undefined);
      await indexProjectCode({ projectId: id, orgId: auth.orgId, files: safeFiles }).catch(() => undefined);
      const { refreshProjectKnowledge } = await import("@/features/editor-platform/knowledge");
      await refreshProjectKnowledge({ auth, projectId: id }).catch(() => undefined);
    } catch {
      // Canonical file restore already succeeded; downstream sync is best effort.
    }
    return jsonOk({
      restored: { path: saved.path, version: saved.version, updated_at: saved.updated_at },
      files: files.map((f) => ({ path: f.path, version: f.version, updated_at: f.updated_at, bytes: f.content.length })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
