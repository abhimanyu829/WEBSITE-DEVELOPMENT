import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { runSubscriptionLifecycleScan } from "@/features/email/lifecycle";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    authorizeCron(request);
    const result = await runSubscriptionLifecycleScan();
    return jsonOk({ job: "email-subscription-lifecycle", ...result });
  } catch (error) {
    return handleApiError(error);
  }
}
