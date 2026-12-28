import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireEditorProject } from "@/features/editor-platform/access";
import { stopDevServer } from "@/features/harness/devserver";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; serverId: string }> };

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:devservers:stop:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id, serverId } = await ctx.params;
    await requireEditorProject(auth, id);
    const server = await stopDevServer(auth, id, serverId);
    return jsonOk({ server });
  } catch (error) {
    return handleApiError(error);
  }
}
