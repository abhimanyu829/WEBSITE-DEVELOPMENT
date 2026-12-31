import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listLoadBalancingDecisions } from "@/features/production-upgrade/servers";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const url = new URL(request.url);
    const limitRaw = Number(url.searchParams.get("limit") ?? "200");
    const decisions = await listLoadBalancingDecisions({
      isAdmin: true,
      orgId: url.searchParams.get("orgId"),
      algorithm: url.searchParams.get("algorithm"),
      status: url.searchParams.get("status"),
      serverId: url.searchParams.get("serverId"),
      limit: Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 1000) : 200,
    });
    return jsonOk({ decisions, total: decisions.length });
  } catch (error) {
    return handleApiError(error);
  }
}
