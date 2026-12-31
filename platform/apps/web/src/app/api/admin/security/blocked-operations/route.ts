import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listBlockedOperations } from "@/features/security/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.session.inspect");
    const url = new URL(request.url);
    return jsonOk({ operations: await listBlockedOperations(url.searchParams.get("orgId")) });
  } catch (error) {
    return handleApiError(error);
  }
}
