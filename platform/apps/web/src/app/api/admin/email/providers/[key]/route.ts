import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { updateEmailProviderAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ key: string }> };

const schema = z.object({
  reason: z.string().trim().min(4).max(300),
  isEnabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  rateLimitPerSecond: z.number().int().optional(),
  rateLimitPerDay: z.number().int().optional(),
  timeoutMs: z.number().int().optional(),
  maxRetries: z.number().int().optional(),
  webhookUrl: z.string().max(500).optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.provider.manage");
    const { key } = await ctx.params;
    const input = await readJson(request, schema);
    const { reason, ...patch } = input;
    return jsonOk(await updateEmailProviderAdmin({ auth, providerKey: key, reason, patch }));
  } catch (error) {
    return handleApiError(error);
  }
}

export const PUT = PATCH;
