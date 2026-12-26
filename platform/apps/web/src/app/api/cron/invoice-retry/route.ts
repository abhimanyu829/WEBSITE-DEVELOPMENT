import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { retryPendingInvoiceDeliveries } from "@/features/billing/invoices";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await retryPendingInvoiceDeliveries();
    logEvent("info", "cron.invoice_retry", { requestId, ...result });
    return jsonOk({ job: "invoice-retry", ...result });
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
