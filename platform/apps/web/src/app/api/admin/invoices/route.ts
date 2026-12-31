import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listInvoicesForAdmin } from "@/features/billing/invoices";
import { assertBillingPermission } from "@/features/billing/permissions";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertBillingPermission(auth, "invoices.manage");
    const url = new URL(request.url);
    const filters = {
      status: url.searchParams.get("status") ?? undefined,
      orgId: url.searchParams.get("orgId") ?? undefined,
      search: url.searchParams.get("search") ?? undefined,
      limit: Number(url.searchParams.get("limit") ?? 200),
    };
    const invoices = await listInvoicesForAdmin(filters);
    return jsonOk({ invoices, count: invoices.length });
  } catch (error) {
    return handleApiError(error);
  }
}
