import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { authorizeCron } from "@/lib/cron-auth";
import { checkTunnelsHealthWorker } from "@/features/production-upgrade/tunnels";

export const dynamic = "force-dynamic";

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await checkTunnelsHealthWorker();
    logEvent("info", "cron.tunnel_health_check", { requestId, ...result });
    return jsonOk({ job: "tunnel-health-check", ...result });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function POST(request: Request) {
  return run(request);
}

export async function GET(request: Request) {
  return run(request);
}
