import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { authorizeCron } from "@/lib/cron-auth";
import { sweepSandboxAdapterHealth } from "@/features/production-upgrade/sandbox-adapters";

export const dynamic = "force-dynamic";

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await sweepSandboxAdapterHealth();
    logEvent("info", "cron.sandbox_adapter_health", { requestId, ...result });
    return jsonOk({ job: "sandbox-adapter-health", ...result });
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
