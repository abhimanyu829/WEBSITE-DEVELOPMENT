import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { authorizeCron } from "@/lib/cron-auth";
import { verifyTerminations } from "@/features/security/emergency";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    await ensureAgentSeed();
    const result = await verifyTerminations();
    logEvent("info", "cron.termination_verify", { requestId, ...result });
    return jsonOk({ job: "termination-verify", ...result });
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
