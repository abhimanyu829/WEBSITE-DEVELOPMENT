import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getInvoiceForDownload } from "@/features/billing/invoices";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const body = (await request.json().catch(() => ({}))) as { format?: string };
    if (body?.format && !["pdf", "url"].includes(body.format)) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "Unsupported invoice download format." } }, { status: 400 });
    }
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
