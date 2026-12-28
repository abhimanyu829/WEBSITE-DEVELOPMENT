import { z } from "zod";
import { getStore } from "@getlayers/db";
import { aiOperationSchema } from "@getlayers/shared";
import { isSensitivePath } from "@getlayers/context-security";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({ operations: z.array(aiOperationSchema).min(1).max(20) });
type Ctx = { params: Promise<{ id: string }> };

/** Batch file operations: every operation is pre-validated before any write. */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:files:operations:${auth.orgId}:${auth.userId}`, 30, 60_000);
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
    return jsonOk({
      changed: result.changed.filter((c) => !isSensitivePath(c.path)).map((c) => ({ path: c.path, op: c.op, summary: c.summary })),
      files: result.files.filter((file) => !isSensitivePath(file.path)).map((file) => ({ path: file.path, version: file.version, updated_at: file.updated_at, bytes: file.content.length })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
