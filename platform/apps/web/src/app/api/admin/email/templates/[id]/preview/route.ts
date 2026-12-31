import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { previewEmailTemplateAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  versionId: z.string().trim().min(1).max(120).optional().nullable(),
  variables: z.record(z.string(), z.unknown()).optional(),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk(await previewEmailTemplateAdmin({ templateId: id, versionId: input.versionId ?? null, variables: input.variables ?? {} }));
  } catch (error) {
    return handleApiError(error);
  }
}
