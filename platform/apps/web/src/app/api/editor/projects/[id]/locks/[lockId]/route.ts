import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { releaseWorkspaceLock } from "@/features/editor-platform/locks";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; lockId: string }> };

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:locks:release:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id, lockId } = await ctx.params;
    const lock = await releaseWorkspaceLock({ auth, projectId: id, lockId });
    return jsonOk({ lock });
  } catch (error) {
    return handleApiError(error);
  }
}
