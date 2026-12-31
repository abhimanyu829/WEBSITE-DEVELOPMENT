import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listSecurityIncidents } from "@/features/security/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.audit.read");
    const url = new URL(request.url);
    const incidents = await listSecurityIncidents(url.searchParams.get("orgId"), { status: url.searchParams.get("status") });
    return jsonOk({ incidents });
  } catch (error) {
    return handleApiError(error);
  }
}
