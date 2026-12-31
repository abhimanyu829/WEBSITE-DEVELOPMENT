import { requireAdminTotpSession } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { companyBillingSettingsSchema } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readBodyText } from "@/lib/http";
import { getCompanyBillingSettings } from "@getlayers/invoicing";
import { adminUpdateCompanyBillingSettings } from "@/features/billing/invoices";
import { assertAnyBillingPermission, assertBillingPermission, normalizeCompanySettingsPayload } from "@/features/billing/permissions";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertAnyBillingPermission(auth, ["billing.company.manage", "invoices.manage"]);
    const settings = await getCompanyBillingSettings(getStore() as never);
    return jsonOk({ settings });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertBillingPermission(auth, "billing.company.manage");
    const rawText = await readBodyText(request, 100_000);
    let raw: unknown;
    try {
      raw = rawText ? JSON.parse(rawText) : {};
    } catch {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "Request body must be valid JSON." } }, { status: 400 });
    }
    const normalized = normalizeCompanySettingsPayload((raw ?? {}) as Record<string, unknown>);
    if (Object.keys(normalized).length === 0) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "Provide at least one billing setting to update." } }, { status: 400 });
    }
    const parsed = companyBillingSettingsSchema.partial().safeParse(normalized);
    if (!parsed.success) {
      return Response.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: parsed.error.issues[0]?.message ?? "Company billing settings validation failed.",
            details: parsed.error.issues.slice(0, 5).map((issue) => ({ path: issue.path.join("."), message: issue.message })),
          },
        },
        { status: 400 },
      );
    }
    const settings = await adminUpdateCompanyBillingSettings({ actorUserId: auth.userId, patch: parsed.data as Record<string, unknown> });
    return jsonOk({ settings });
  } catch (error) {
    return handleApiError(error);
  }
}
