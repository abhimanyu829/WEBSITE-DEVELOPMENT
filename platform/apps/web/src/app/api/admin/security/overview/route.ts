import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { getIncidentCounts, getSecurityOverview } from "@/features/security/security";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.audit.read");
    const [overview, incidentCounts] = await Promise.all([getSecurityOverview(), getIncidentCounts()]);
    return jsonOk({ overview, incidentCounts });
  } catch (error) {
    return handleApiError(error);
  }
}
