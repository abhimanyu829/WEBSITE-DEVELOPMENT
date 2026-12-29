import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { runAutomationScheduler } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    authorizeCron(request);
    const result = await runAutomationScheduler();
    return jsonOk({ job: "email-automation-scheduler", ...result });
  } catch (error) {
    return handleApiError(error);
  }
}
