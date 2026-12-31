import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listAdminUsers, listOrgSubscriptions } from "@/features/admin/control";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const [users, orgs] = await Promise.all([listAdminUsers(), listOrgSubscriptions()]);
    return jsonOk({ users, orgs });
  } catch (error) {
    return handleApiError(error);
  }
}
