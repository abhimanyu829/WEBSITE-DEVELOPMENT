import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getStudioGraphRun } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ threadId: string }> }) {
  try {
    const { threadId } = await context.params;
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const runId = url.searchParams.get("runId");
    const result = await getStudioGraphRun(auth, { threadId, ...(runId ? { runId } : {}) });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
