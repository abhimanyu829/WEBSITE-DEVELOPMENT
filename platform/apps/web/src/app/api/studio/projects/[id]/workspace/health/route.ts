import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getWorkspaceHealth } from "@/features/studio/workspace-service";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:workspace-health:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    // GET is read-only: never auto-provision sandboxes from a health check.
    const health = await getWorkspaceHealth({ projectId: id, orgId: auth.orgId, provisionIfMissing: false });
    return jsonOk({
      projectId: id,
      sandbox: health.sandbox,
      preview: health.preview,
      bindingId: health.bindingId,
      providerKey: health.providerKey,
      lastHealthCheckAt: health.lastHealthCheckAt,
      expiresAt: health.expiresAt,
      errorCode: health.errorCode,
      retryable: health.retryable,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
