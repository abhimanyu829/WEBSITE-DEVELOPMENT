import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getGraphStatusForStudio, getStudioGraphRun } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const threadId = url.searchParams.get("threadId");
    const runId = url.searchParams.get("runId");
    const sessionId = url.searchParams.get("sessionId");
    if (threadId || runId) {
      const result = await getStudioGraphRun(auth, { ...(threadId ? { threadId } : {}), ...(runId ? { runId } : {}) });
      return jsonOk(result);
    }
    if (sessionId) {
      const status = await getGraphStatusForStudio(auth, sessionId);
      return jsonOk(status);
    }
    return jsonOk({ runs: [], graphEnabled: true });
  } catch (error) {
    return handleApiError(error);
  }
}
