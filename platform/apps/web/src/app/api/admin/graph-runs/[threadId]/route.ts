import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { getStudioGraphRun } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ threadId: string }> }) {
  try {
    const { threadId } = await context.params;
    await requireSecurityPermission("security.session.inspect");
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const result = await getStudioGraphRun(auth, { threadId });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
