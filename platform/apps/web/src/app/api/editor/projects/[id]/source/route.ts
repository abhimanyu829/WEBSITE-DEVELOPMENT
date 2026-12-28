import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSourceFile, getSourceTree, searchSource } from "@/features/editor-platform/source";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

function finiteInt(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined;
}

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:source:${auth.orgId}:${auth.userId}`, 180, 60_000);
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const query = url.searchParams.get("q") ?? url.searchParams.get("search");
    if (query !== null && query.trim().length > 0) {
      const glob = url.searchParams.get("glob") ?? undefined;
      const result = await searchSource({ auth, projectId: id, query, ...(glob ? { glob } : {}) });
      return jsonOk(result);
    }
    const path = url.searchParams.get("path");
    if (path) {
      const startLine = finiteInt(url.searchParams.get("startLine"));
      const endLine = finiteInt(url.searchParams.get("endLine"));
      const maxBytes = finiteInt(url.searchParams.get("maxBytes"));
      const result = await getSourceFile({
        auth,
        projectId: id,
        path,
        ...(startLine !== undefined ? { startLine } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
        ...(maxBytes !== undefined ? { maxBytes } : {}),
      });
      return jsonOk(result);
    }
    const tree = await getSourceTree({ auth, projectId: id });
    return jsonOk(tree);
  } catch (error) {
    return handleApiError(error);
  }
}
