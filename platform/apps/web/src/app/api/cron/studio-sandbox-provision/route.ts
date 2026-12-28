import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { provisionPendingProjectSandboxes } from "@/features/studio/workspace-service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await provisionPendingProjectSandboxes();
    logEvent("info", "cron.studio_sandbox_provision", { requestId, ...result });
    return jsonOk({ job: "studio-sandbox-provision", ...result });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
export async function POST(request: Request) { return run(request); }

