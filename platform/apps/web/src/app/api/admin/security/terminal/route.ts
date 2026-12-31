import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listTerminalInspector } from "@/features/security/security";
import { terminalRuntimeHealth } from "@/features/terminal/terminal";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.session.inspect");
    const url = new URL(request.url);
    const [requests, runtime] = await Promise.all([listTerminalInspector(url.searchParams.get("orgId")), terminalRuntimeHealth()]);
    return jsonOk({ requests, runtime });
  } catch (error) {
    return handleApiError(error);
  }
}
