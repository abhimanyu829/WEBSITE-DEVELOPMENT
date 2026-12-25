import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { authorizeCron } from "@/lib/cron-auth";
import { cleanupAdminAccessAttempts } from "@/features/admin-access/cleanup";

export const dynamic = "force-dynamic";

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await cleanupAdminAccessAttempts();
    logEvent("info", "cron.admin_access_attempts_cleanup", { requestId, ...result });
    return jsonOk({ job: "admin-access-attempts-cleanup", ...result });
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
