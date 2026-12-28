import { z } from "zod";
import { getStore } from "@getlayers/db";
import { validateProjectPath } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({
  path: z.string().min(1).max(240),
  content: z.string().max(1_500_000),
  summary: z.string().max(300).optional(),
});
type Ctx = { params: Promise<{ id: string }> };

/** Manual file write; always versioned and validated by the shared path policy. */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:files:write:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const path = validateProjectPath(input.path);
    const existing = (await store.getProjectFiles(project.id)).some((file) => file.path === path);
    const result = await store.applyFileOperations({
      orgId: auth.orgId,
      projectId: project.id,
      userId: auth.userId,
      promptMessageId: null,
      createdByAi: false,
      operations: [{ op: existing ? "update_file" : "create_file", path, content: input.content, summary: input.summary ?? "Manual edit" }],
    });
    await store.writeProjectActivity({ projectId: project.id, orgId: auth.orgId, userId: auth.userId, action: existing ? "file.updated" : "file.created", metadata: { path } });
    return jsonOk({ changed: result.changed, files: result.files.map((file) => ({ path: file.path, version: file.version, updated_at: file.updated_at })) });
  } catch (error) {
    return handleApiError(error);
  }
}
