import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { getCustomProviderHealthDashboard } from "@/features/custom-providers/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("model.provider.manage");
    return jsonOk(await getCustomProviderHealthDashboard());
  } catch (error) {
    return handleApiError(error);
  }
}
