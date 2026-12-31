import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { adminRetryInvoice } from "@/features/billing/invoices";
import { assertBillingPermission } from "@/features/billing/permissions";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertBillingPermission(auth, "invoices.manage");
    const { id } = await ctx.params;
    const invoice = await adminRetryInvoice({ invoiceId: id, actorUserId: auth.userId });
    return jsonOk({ invoice });
  } catch (error) {
    return handleApiError(error);
  }
}
