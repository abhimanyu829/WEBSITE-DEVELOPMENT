import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { createEmailTemplateAdmin, listEmailTemplatesAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

const schema = z.object({
  templateKey: z.string().trim().min(2).max(120),
  categoryKey: z.string().trim().min(1).max(60),
  name: z.string().trim().min(2).max(160),
  description: z.string().max(1000).optional().nullable(),
  subjectLine: z.string().trim().min(1).max(300),
  preheaderText: z.string().max(300).optional().nullable(),
  htmlBody: z.string().min(20).max(600_000),
  plainTextBody: z.string().max(200_000).optional().nullable(),
  variablesSchema: z.record(z.string(), z.unknown()).optional(),
  senderFromName: z.string().max(160).optional().nullable(),
  senderFromEmail: z.string().max(254).optional().nullable(),
  replyToEmail: z.string().max(254).optional().nullable(),
  changeNote: z.string().max(500).optional().nullable(),
});

export async function GET() {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    return jsonOk({ templates: await listEmailTemplatesAdmin() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.template.edit");
    const input = await readJson(request, schema);
    const result = await createEmailTemplateAdmin({ auth, ...input });
    return jsonOk(result, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
