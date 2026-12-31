import { requireAdminTotpSession } from "@/lib/auth";
import { invoiceRefundSchema } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { adminRefundInvoice } from "@/features/billing/invoices";
import { assertBillingPermission } from "@/features/billing/permissions";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertBillingPermission(auth, "invoices.refund");
    const { id } = await ctx.params;
    const input = await readJson(request, invoiceRefundSchema);
    // adminRefundInvoice enforces approved MFA + dual-approval break-glass and writes the audit trail.
    const invoice = await adminRefundInvoice({
      invoiceId: id,
      actorUserId: auth.userId,
      reason: input.reason,
      breakGlassRequestId: input.breakGlassRequestId,
      ...(input.amount !== undefined ? { amount: input.amount } : {}),
    });
    return jsonOk({ invoice });
  } catch (error) {
    return handleApiError(error);
  }
}
