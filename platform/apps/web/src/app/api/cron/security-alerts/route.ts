import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { authorizeCron } from "@/lib/cron-auth";
import { deliverPendingSecurityAlerts, escalateUnacknowledgedIncidents } from "@/features/security/alerts";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await deliverPendingSecurityAlerts();
    const escalation = await escalateUnacknowledgedIncidents();
    logEvent("info", "cron.security_alerts", { requestId, ...result, ...escalation });
    return jsonOk({ job: "security-alerts", ...result, escalation });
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
