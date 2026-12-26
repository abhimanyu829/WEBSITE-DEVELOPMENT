import { AppError } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getOrgInvoiceDetail } from "@/features/billing/invoices";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const detail = await getOrgInvoiceDetail(auth.orgId, id);
    if (!detail) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
    return jsonOk(detail);
  } catch (error) {
    return handleApiError(error);
  }
}
