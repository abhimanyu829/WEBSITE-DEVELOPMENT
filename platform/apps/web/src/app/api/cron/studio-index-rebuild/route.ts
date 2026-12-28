import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { rebuildStaleProjectIndexes } from "@/features/studio/workspace-service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await rebuildStaleProjectIndexes();
    logEvent("info", "cron.studio_index_rebuild", { requestId, ...result });
    return jsonOk({ job: "studio-index-rebuild", ...result });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
export async function POST(request: Request) { return run(request); }

