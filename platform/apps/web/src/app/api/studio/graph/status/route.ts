import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getGraphStatusForStudio } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId");
    if (!sessionId) return jsonOk({ runs: [], graphEnabled: true });
    const status = await getGraphStatusForStudio(auth, sessionId);
    return jsonOk(status);
  } catch (error) {
    return handleApiError(error);
  }
}
