import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { runAllEmailProviderHealthChecks } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    authorizeCron(request);
    const results = await runAllEmailProviderHealthChecks();
    return jsonOk({ job: "email-provider-health-check", results });
  } catch (error) {
    return handleApiError(error);
  }
}
