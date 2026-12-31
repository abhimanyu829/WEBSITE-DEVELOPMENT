import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { testSendEmailAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  to: z.string().trim().email().max(254),
  versionId: z.string().trim().min(1).max(120).optional().nullable(),
  variables: z.record(z.string(), z.unknown()).optional(),
  confirm: z.boolean(),
});

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.test.send");
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const result = await testSendEmailAdmin({ auth, templateId: id, versionId: input.versionId ?? null, to: input.to, variables: input.variables ?? {}, confirm: input.confirm });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
