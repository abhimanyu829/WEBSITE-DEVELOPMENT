import { requireAdminTotpSession } from "@/lib/auth";
import { AppError } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { createInvoiceSignedUrl, getInvoiceForAdmin } from "@/features/billing/invoices";
import { assertBillingPermission } from "@/features/billing/permissions";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertBillingPermission(auth, "invoices.manage");
    const { id } = await ctx.params;
    const detail = await getInvoiceForAdmin(id);
    if (!detail) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
    const signed = await createInvoiceSignedUrl({ invoice: detail.invoice });
    return jsonOk({
      invoiceId: detail.invoice.id,
      invoiceNumber: detail.invoice.invoice_number,
      url: signed.url,
      expiresAt: signed.expiresAt,
      expiresInSeconds: signed.expiresInSeconds,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
