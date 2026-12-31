import { requireAdminTotpSession } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { listEmailPreferencesAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    return jsonOk(await listEmailPreferencesAdmin());
  } catch (error) {
    return handleApiError(error);
  }
}
