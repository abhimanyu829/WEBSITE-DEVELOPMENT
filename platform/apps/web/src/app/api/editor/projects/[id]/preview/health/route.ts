import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { checkPreviewHealth } from "@/features/editor-platform/preview";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:preview:health:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const health = await checkPreviewHealth({ auth, projectId: id, provisionIfMissing: false });
    return jsonOk({ health });
  } catch (error) {
    return handleApiError(error);
  }
}
