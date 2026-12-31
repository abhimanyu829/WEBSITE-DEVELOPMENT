import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { approveEmailTemplateVersionAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({ versionId: z.string().trim().min(1).max(120).optional().nullable() });

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.template.approve");
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk(await approveEmailTemplateVersionAdmin({ auth, templateId: id, versionId: input.versionId ?? null }));
  } catch (error) {
    return handleApiError(error);
  }
}
