import { getStore } from "@getlayers/db";
import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";

export const dynamic = "force-dynamic";

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await getStore().cleanupExpiredSandboxes();
    logEvent("info", "cron.sandbox_cleanup", { requestId, expired: result.expired });
    return jsonOk({ job: "sandbox-orphan-cleanup", expired: result.expired });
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
