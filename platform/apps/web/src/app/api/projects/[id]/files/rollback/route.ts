import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({ versionId: z.string().min(1) });
type Ctx = { params: Promise<{ id: string }> };

/** Rollback creates a new immutable version; it never rewrites history. */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const { versionId } = await readJson(request, schema);
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const saved = await store.restoreFileVersion({ orgId: auth.orgId, projectId: project.id, versionId, userId: auth.userId });
    await store.writeProjectActivity({ projectId: project.id, orgId: auth.orgId, userId: auth.userId, action: "file.rollback", metadata: { path: saved.path, versionId } });
    const files = await store.getProjectFiles(project.id);
    return jsonOk({ restored: { path: saved.path, version: saved.version }, files: files.map((file) => ({ path: file.path, content: file.content, version: file.version, updated_at: file.updated_at })) });
  } catch (error) {
    return handleApiError(error);
  }
}
