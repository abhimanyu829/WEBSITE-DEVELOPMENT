import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { queryActivity } from "@/features/activity/activity";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const types = url.searchParams.get("types")?.split(",").map((v) => v.trim()).filter(Boolean);
    const limitRaw = Number(url.searchParams.get("limit") ?? 100);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.trunc(limitRaw))) : 100;
    const activity = await queryActivity(auth.orgId, {
      ...(types && types.length > 0 ? { types } : {}),
      ...(url.searchParams.get("projectId") ? { projectId: String(url.searchParams.get("projectId")) } : {}),
      ...(url.searchParams.get("entityId") ? { entityId: String(url.searchParams.get("entityId")) } : {}),
      ...(url.searchParams.get("from") ? { from: String(url.searchParams.get("from")) } : {}),
      ...(url.searchParams.get("to") ? { to: String(url.searchParams.get("to")) } : {}),
      limit,
    });
    return jsonOk({ activity });
  } catch (error) {
    return handleApiError(error);
  }
}
