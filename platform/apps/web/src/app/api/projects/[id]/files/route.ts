import { getStore } from "@getlayers/db";
import { AppError, validateProjectPath } from "@getlayers/shared";
import { isSensitivePath } from "@getlayers/context-security";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:files:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const url = new URL(request.url);
    const requested = url.searchParams.get("path");
    const files = (await store.getProjectFiles(project.id)).filter((file) => !isSensitivePath(file.path));
    if (requested) {
      const path = validateProjectPath(requested);
      const file = files.find((item) => item.path === path);
      if (!file) throw new AppError("NOT_FOUND", `File ${path} not found.`, 404);
      // Omit raw source/preview data; return metadata only.
      return jsonOk({ file: { path: file.path, version: file.version, updated_at: file.updated_at, bytes: file.content.length } });
    }
    return jsonOk({
      projectId: project.id,
      files: files.map((file) => ({ path: file.path, version: file.version, bytes: file.content.length, updated_at: file.updated_at })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
