import { requireAdminTotpSession } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { listEmailQueueAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.queue.manage");
    await requireAdminTotpSession();
    const url = new URL(request.url);
    return jsonOk(await listEmailQueueAdmin({ ...(url.searchParams.get("status") ? { status: String(url.searchParams.get("status")) } : {}), limit: Number(url.searchParams.get("limit") ?? 200) }));
  } catch (error) {
    return handleApiError(error);
  }
}
