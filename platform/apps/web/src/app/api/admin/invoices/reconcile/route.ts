import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { reconcilePaidInvoices } from "@/features/billing/invoices";
import { assertBillingPermission } from "@/features/billing/permissions";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertBillingPermission(auth, "invoices.manage");
    const result = await reconcilePaidInvoices();
    return jsonOk({ job: "invoice-reconcile", ...result });
  } catch (error) {
    return handleApiError(error);
  }
}
