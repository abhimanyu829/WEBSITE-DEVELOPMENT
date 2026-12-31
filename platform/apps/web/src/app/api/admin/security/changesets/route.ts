import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listPendingAdminChangesets } from "@/features/agent/changesets";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("project.change.inspect");
    return jsonOk({ changesets: await listPendingAdminChangesets() });
  } catch (error) {
    return handleApiError(error);
  }
}
