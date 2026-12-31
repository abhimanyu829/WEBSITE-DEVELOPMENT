import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listSecurityAudit } from "@/features/security/security";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.audit.read");
    return jsonOk({ audit: await listSecurityAudit() });
  } catch (error) {
    return handleApiError(error);
  }
}
