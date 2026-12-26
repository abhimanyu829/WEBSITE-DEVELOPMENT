import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getInvoiceForDownload, readLocalInvoicePdfForRoute } from "@/features/billing/invoices";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Without a token: returns a 15-minute signed URL for the caller's invoice.
 * With a valid signed token (local demo storage): streams the PDF bytes.
 * PDFs are never exposed through a permanent or public URL.
 */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const url = new URL(request.url);
    const token = url.searchParams.get("token");
    const expires = url.searchParams.get("expires");
    const { id } = await ctx.params;
    if (token || expires) {
      const store = getStore();
      const invoice = await store.getOne<Record<string, unknown>>("invoices", { id });
      // Return uniform 403 to avoid UUID enumeration oracle.
      if (!invoice) throw new AppError("FORBIDDEN", "Invalid or expired download link.", 403);
      const result = await readLocalInvoicePdfForRoute({
        orgId: String(invoice.org_id),
        invoiceId: String(invoice.id),
        token,
        expires,
      });
      return new Response(Buffer.from(result.bytes), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `inline; filename="${result.invoice.invoice_number.replace(/[^A-Za-z0-9._-]/g, "-")}.pdf"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const auth = await requireAuthContext();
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
