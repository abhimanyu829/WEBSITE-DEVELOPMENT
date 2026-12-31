import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { getEmailComplianceAdmin, updateEmailComplianceAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

const schema = z.object({
  company_name: z.string().max(180).optional(),
  company_legal_name: z.string().max(180).optional(),
  company_address: z.string().max(500).optional(),
  physical_address: z.string().max(500).optional(),
  support_email: z.string().max(254).optional(),
  platform_url: z.string().max(500).optional(),
});

export async function GET() {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    return jsonOk({ settings: await getEmailComplianceAdmin() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.category.manage");
    const settings = await readJson(request, schema);
    return jsonOk({ settings: await updateEmailComplianceAdmin({ auth, settings }) });
  } catch (error) {
    return handleApiError(error);
  }
}
