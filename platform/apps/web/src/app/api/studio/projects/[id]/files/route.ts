import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { listProjectFilesForUi } from "@/features/studio/workspace-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:files:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const result = await listProjectFilesForUi({
      projectId: id,
      orgId: auth.orgId,
      path: url.searchParams.get("path"),
      grep: url.searchParams.get("grep"),
    });
    // Defense in depth: never expose raw source/numbered/preview fields from UI file APIs.
    const safeFile = result.file
      ? { path: result.file.path, version: result.file.version, updated_at: result.file.updated_at, bytes: result.file.bytes, totalLines: result.file.totalLines, truncated: result.file.truncated }
      : null;
    const safeMatches = "matches" in result && Array.isArray(result.matches)
      ? result.matches.map((match) => ({ path: match.path, line: match.line, column: match.column }))
      : undefined;
    return jsonOk({
      projectId: result.projectId,
      files: result.files,
      ...(safeFile ? { file: safeFile } : {}),
      ...(safeMatches ? { matches: safeMatches, totalMatches: result.totalMatches, truncated: result.truncated } : {}),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
