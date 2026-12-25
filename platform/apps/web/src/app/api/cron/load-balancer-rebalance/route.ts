import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { authorizeCron } from "@/lib/cron-auth";
import { rebalanceLoadBalancerWorker } from "@/features/production-upgrade/servers";

export const dynamic = "force-dynamic";

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await rebalanceLoadBalancerWorker();
    logEvent("info", "cron.load_balancer_rebalance", { requestId, ...result });
    return jsonOk({ job: "load-balancer-rebalance", ...result });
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
