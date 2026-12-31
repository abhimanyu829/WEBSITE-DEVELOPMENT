import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { createEmailTemplateVersionAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  subjectLine: z.string().trim().min(1).max(300),
  preheaderText: z.string().max(300).optional().nullable(),
  htmlBody: z.string().min(20).max(600_000),
  plainTextBody: z.string().max(200_000).optional().nullable(),
  variablesSchema: z.record(z.string(), z.unknown()).optional(),
  changeNote: z.string().max(500).optional().nullable(),
  submitForReview: z.boolean().optional(),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const versions = await getStore().list<Record<string, unknown>>("email_template_versions", { template_id: id }, { orderBy: "version", ascending: false });
    return jsonOk({ versions });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.template.edit");
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk(await createEmailTemplateVersionAdmin({ auth, templateId: id, ...input }), 201);
  } catch (error) {
    return handleApiError(error);
  }
}
