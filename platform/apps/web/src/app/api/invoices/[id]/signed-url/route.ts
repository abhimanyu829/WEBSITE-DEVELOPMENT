import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getInvoiceForDownload } from "@/features/billing/invoices";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const download = await getInvoiceForDownload(auth.orgId, id);
    return jsonOk({
      invoiceId: download.invoice.id,
      invoiceNumber: download.invoice.invoice_number,
      url: download.url,
      expiresAt: download.expiresAt,
      expiresInSeconds: download.expiresInSeconds,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
