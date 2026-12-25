import { z } from "zod";
import { getStore } from "@getlayers/db";
import { aiOperationSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({ operations: z.array(aiOperationSchema).min(1).max(20) });
type Ctx = { params: Promise<{ id: string }> };

/** Batch file operations: every operation is pre-validated before any write. */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const result = await store.applyFileOperations({
      orgId: auth.orgId,
      projectId: project.id,
      userId: auth.userId,
      promptMessageId: null,
      createdByAi: false,
      operations: input.operations,
    });
    await store.writeProjectActivity({ projectId: project.id, orgId: auth.orgId, userId: auth.userId, action: "files.batch_applied", metadata: { changed: result.changed.map((c) => c.path) } });
    return jsonOk({ changed: result.changed, files: result.files.map((file) => ({ path: file.path, version: file.version, updated_at: file.updated_at })) });
  } catch (error) {
    return handleApiError(error);
  }
}
