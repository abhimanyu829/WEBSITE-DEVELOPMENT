import { getStore } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:versions:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const path = new URL(request.url).searchParams.get("path") ?? undefined;
    const versions = (await store.listFileVersions(project.id, path ?? undefined)).filter((v) => !isSensitivePath(v.path));
    // Omit version source content; expose metadata only.
    return jsonOk({ versions: versions.slice(0, 100).map((v) => ({ id: v.id, path: v.path, version: v.version, bytes: v.content.length, created_by_ai: v.created_by_ai, prompt_message_id: v.prompt_message_id, created_by: v.created_by, created_at: v.created_at })) });
  } catch (error) {
    return handleApiError(error);
  }
}
