import { requireAdminTotpSession } from "@/lib/auth";
import { invoiceEmailSchema } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readBodyText } from "@/lib/http";
import { adminResendInvoiceEmail } from "@/features/billing/invoices";
import { assertBillingPermission } from "@/features/billing/permissions";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertBillingPermission(auth, "invoices.manage");
    const { id } = await ctx.params;
    const rawText = await readBodyText(request, 20_000);
    let body: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        body = JSON.parse(rawText);
      } catch {
        return Response.json({ error: { code: "VALIDATION_ERROR", message: "Request body must be valid JSON." } }, { status: 400 });
      }
    }
    const parsed = invoiceEmailSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request." } }, { status: 400 });
    }
    const result = await adminResendInvoiceEmail({
      invoiceId: id,
      actorUserId: auth.userId,
      ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
