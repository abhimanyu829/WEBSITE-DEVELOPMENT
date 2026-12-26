import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listOrgInvoices } from "@/features/billing/invoices";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const limitParam = Number(url.searchParams.get("limit") ?? 100);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 500) : 100;
    const invoices = await listOrgInvoices(auth.orgId, limit);
    return jsonOk({ invoices, count: invoices.length });
  } catch (error) {
    return handleApiError(error);
  }
}
