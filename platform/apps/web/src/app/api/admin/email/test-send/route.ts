import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { testSendEmailAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

const schema = z.object({
  templateKey: z.string().trim().min(2).max(160),
  versionId: z.string().trim().min(1).max(120).optional().nullable(),
  to: z.string().trim().email().max(254),
  variables: z.record(z.string(), z.unknown()).optional(),
  confirm: z.boolean(),
});

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.test.send");
    const input = await readJson(request, schema);
    return jsonOk(await testSendEmailAdmin({ auth, templateKey: input.templateKey, versionId: input.versionId ?? null, to: input.to, variables: input.variables ?? {}, confirm: input.confirm }));
  } catch (error) {
    return handleApiError(error);
  }
}
