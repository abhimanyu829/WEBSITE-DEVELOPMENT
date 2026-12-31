import { requireAdminTotpSession } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { getEmailAnalyticsAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    const url = new URL(request.url);
    return jsonOk(await getEmailAnalyticsAdmin({
      ...(url.searchParams.get("from") ? { from: String(url.searchParams.get("from")) } : {}),
      ...(url.searchParams.get("to") ? { to: String(url.searchParams.get("to")) } : {}),
      ...(url.searchParams.get("categoryKey") ? { categoryKey: String(url.searchParams.get("categoryKey")) } : {}),
      ...(url.searchParams.get("providerKey") ? { providerKey: String(url.searchParams.get("providerKey")) } : {}),
    }));
  } catch (error) {
    return handleApiError(error);
  }
}
