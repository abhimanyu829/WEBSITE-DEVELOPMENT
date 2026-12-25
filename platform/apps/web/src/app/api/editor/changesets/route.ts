import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listProjectChangesets } from "@/features/agent/changesets";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const changesets = await listProjectChangesets(auth.orgId, url.searchParams.get("projectId"), auth);
    return jsonOk({ changesets });
  } catch (error) {
    return handleApiError(error);
  }
}
