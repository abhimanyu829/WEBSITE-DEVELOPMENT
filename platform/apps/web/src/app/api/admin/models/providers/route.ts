import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { isAllowedProviderEnvVarName } from "@getlayers/custom-model-providers";
import { createCustomProvider, listCustomProvidersAdmin } from "@/features/custom-providers/admin";

export const dynamic = "force-dynamic";

const modelMetaSchema = z.object({
  name: z.string().trim().max(120).optional(),
  reasoning: z.boolean().optional(),
  image: z.boolean().optional(),
});

const createSchema = z.object({
  providerKey: z.string().trim().min(2).max(50),
  displayName: z.string().trim().min(1).max(80),
  providerType: z.enum(["openai_compatible", "anthropic_compatible", "custom"]).optional(),
  baseUrl: z.string().trim().min(4).max(500),
  apiKeyEnvVar: z.string().trim().refine((v) => !v || isAllowedProviderEnvVarName(v), {
    message: "API key env var must be a supported provider variable or a custom *_API_KEY name (e.g. TOKENROUTER_API_KEY).",
  }).nullable().optional(),
  apiKey: z.string().trim().max(2000).nullable().optional(),
  customHeaders: z.record(z.string(), z.string()).nullable().optional(),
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

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("model.provider.manage");
    return jsonOk(await listCustomProvidersAdmin());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireSecurityPermission("model.provider.manage");
    const input = await readJson(request, createSchema);
    const provider = await createCustomProvider({
      actorUserId: auth.userId,
      providerKey: input.providerKey,
      displayName: input.displayName,
      ...(input.providerType !== undefined ? { providerType: input.providerType } : {}),
      baseUrl: input.baseUrl,
      ...(input.apiKeyEnvVar !== undefined ? { apiKeyEnvVar: input.apiKeyEnvVar } : {}),
      ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
      ...(input.customHeaders !== undefined ? { customHeaders: input.customHeaders } : {}),
      ...(input.modelMetadata !== undefined ? { modelMetadata: input.modelMetadata as Record<string, { name?: string; reasoning?: boolean; image?: boolean }> } : {}),
      ...(input.defaultModelId !== undefined ? { defaultModelId: input.defaultModelId } : {}),
      ...(input.modelsAvailable !== undefined ? { modelsAvailable: input.modelsAvailable } : {}),
      ...(input.capabilities !== undefined ? { capabilities: input.capabilities } : {}),
      ...(input.isEnabled !== undefined ? { isEnabled: input.isEnabled } : {}),
      ...(input.isDefaultFallback !== undefined ? { isDefaultFallback: input.isDefaultFallback } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
    return jsonOk({ provider }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
