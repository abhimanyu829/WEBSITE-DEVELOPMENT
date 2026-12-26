import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { reconcilePaidInvoices } from "@/features/billing/invoices";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function run(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    const result = await reconcilePaidInvoices();
    logEvent("info", "cron.invoice_reconcile", {
      requestId,
      checked: result.checked,
      generated: result.generated,
      failed: result.failed,
      retried: result.retried.processed,
    });
    return jsonOk({ job: "invoice-reconcile", ...result });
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
