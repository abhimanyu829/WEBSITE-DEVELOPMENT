import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { getEmailTemplateAdmin, updateEmailTemplateAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  description: z.string().max(1000).optional().nullable(),
  categoryKey: z.string().trim().min(1).max(60).optional(),
  senderFromName: z.string().max(160).optional().nullable(),
  senderFromEmail: z.string().max(254).optional().nullable(),
  replyToEmail: z.string().max(254).optional().nullable(),
  status: z.enum(["draft", "in_review", "active", "retired"]).optional(),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    return jsonOk(await getEmailTemplateAdmin(id));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.template.edit");
    const { id } = await ctx.params;
    const patch = await readJson(request, patchSchema);
    return jsonOk(await updateEmailTemplateAdmin({ auth, templateId: id, patch }));
  } catch (error) {
    return handleApiError(error);
  }
}
