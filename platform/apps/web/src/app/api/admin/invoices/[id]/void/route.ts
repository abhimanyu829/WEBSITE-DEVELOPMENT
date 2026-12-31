import { requireAdminTotpSession } from "@/lib/auth";
import { invoiceVoidSchema } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { adminVoidInvoice } from "@/features/billing/invoices";
import { assertBillingPermission } from "@/features/billing/permissions";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertBillingPermission(auth, "invoices.void");
    const { id } = await ctx.params;
    const input = await readJson(request, invoiceVoidSchema);
    // adminVoidInvoice enforces approved MFA + dual-approval break-glass and writes the audit trail.
    const invoice = await adminVoidInvoice({
      invoiceId: id,
      actorUserId: auth.userId,
      reason: input.reason,
      breakGlassRequestId: input.breakGlassRequestId,
    });
    return jsonOk({ invoice });
  } catch (error) {
    return handleApiError(error);
  }
}
