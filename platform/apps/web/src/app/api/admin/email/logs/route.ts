import { requireAdminTotpSession } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { getEmailMessagePreviewAdmin, listEmailLogsAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    const url = new URL(request.url);
    const messageId = url.searchParams.get("messageId");
    if (messageId) return jsonOk({ message: await getEmailMessagePreviewAdmin(messageId) });
    const logs = await listEmailLogsAdmin({
      ...(url.searchParams.get("status") ? { status: String(url.searchParams.get("status")) } : {}),
      ...(url.searchParams.get("categoryKey") ? { categoryKey: String(url.searchParams.get("categoryKey")) } : {}),
      ...(url.searchParams.get("providerKey") ? { providerKey: String(url.searchParams.get("providerKey")) } : {}),
      ...(url.searchParams.get("search") ? { search: String(url.searchParams.get("search")) } : {}),
      limit: Number(url.searchParams.get("limit") ?? 200),
    });
    return jsonOk({ logs });
  } catch (error) {
    return handleApiError(error);
  }
}
