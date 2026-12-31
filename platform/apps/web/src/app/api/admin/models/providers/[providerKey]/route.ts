import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { isAllowedProviderEnvVarName } from "@getlayers/custom-model-providers";
import { deleteCustomProvider, getCustomProviderAdmin, updateCustomProvider } from "@/features/custom-providers/admin";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ providerKey: string }> };

const modelMetaSchema = z.object({
  name: z.string().trim().max(120).optional(),
  reasoning: z.boolean().optional(),
  image: z.boolean().optional(),
});

const patchSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  providerType: z.enum(["openai_compatible", "anthropic_compatible", "custom"]).optional(),
  baseUrl: z.string().trim().min(4).max(500).optional(),
  apiKeyEnvVar: z.string().trim().refine((v) => !v || isAllowedProviderEnvVarName(v), {
    message: "API key env var must be a supported provider variable or a custom *_API_KEY name (e.g. TOKENROUTER_API_KEY).",
  }).nullable().optional(),
  apiKey: z.string().trim().max(2000).nullable().optional(),
  clearApiKey: z.boolean().optional(),
  customHeaders: z.record(z.string(), z.string()).nullable().optional(),
  clearHeaders: z.boolean().optional(),
  modelMetadata: z.record(z.string(), modelMetaSchema).nullable().optional(),
  defaultModelId: z.string().trim().max(160).nullable().optional(),
  modelsAvailable: z.array(z.string().trim().min(1).max(160)).max(200).optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  isEnabled: z.boolean().optional(),
  isDefaultFallback: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(600000).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  reason: z.string().trim().max(300).optional(),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("model.provider.manage");
    const { providerKey } = await ctx.params;
    return jsonOk(await getCustomProviderAdmin(providerKey));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireSecurityPermission("model.provider.manage");
    const { providerKey } = await ctx.params;
    const input = await readJson(request, patchSchema);
    const { reason, ...patch } = input;
    const provider = await updateCustomProvider({
      actorUserId: auth.userId,
      providerKey,
      patch,
      ...(reason !== undefined ? { reason } : {}),
    });
    return jsonOk({ provider });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireSecurityPermission("model.provider.manage");
    const { providerKey } = await ctx.params;
    let reason: string | undefined;
    try {
      const raw = (await request.json()) as { reason?: unknown };
      if (typeof raw?.reason === "string" && raw.reason.trim()) reason = raw.reason.trim().slice(0, 300);
    } catch {
      reason = undefined;
    }
    const result = await deleteCustomProvider({ actorUserId: auth.userId, providerKey, ...(reason ? { reason } : {}) });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
