import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({ versionId: z.string().min(1), path: z.string().optional() });
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const url = new URL(_request.url);
    const path = url.searchParams.get("path") ?? undefined;
    const versions = await store.listFileVersions(project.id, path ?? undefined);
    return jsonOk({ versions: versions.slice(0, 60) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const { versionId } = await readJson(request, schema);
    const store = getStore();
    const saved = await store.restoreFileVersion({ orgId: auth.orgId, projectId: id, versionId, userId: auth.userId });
    const files = await store.getProjectFiles(id);
    return jsonOk({ restored: saved, files: files.map((f) => ({ path: f.path, content: f.content, version: f.version, updated_at: f.updated_at })) });
  } catch (error) {
    return handleApiError(error);
  }
}
