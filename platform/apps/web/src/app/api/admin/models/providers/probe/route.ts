import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { OpenAICompatibleAdapter, ProviderError, validateProviderBaseUrl } from "@getlayers/custom-model-providers";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { decryptProviderApiKey, decryptProviderHeaders, sanitizeCustomHeaders } from "@/features/custom-providers/vault";

export const dynamic = "force-dynamic";

const probeSchema = z.object({
  action: z.enum(["test", "fetch_models"]).default("test"),
  providerKey: z.string().trim().max(50).optional(),
  baseUrl: z.string().trim().min(4).max(500),
  apiKey: z.string().trim().max(2000).optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("model.provider.manage");
    const input = await readJson(request, probeSchema);
    const key = (input.providerKey || "probe").toLowerCase().replace(/[^a-z0-9_-]/g, "") || "probe";
    const baseUrl = validateProviderBaseUrl(input.baseUrl, key);

    let apiKey = input.apiKey?.trim() || null;
    let customHeaders = sanitizeCustomHeaders(input.headers ?? {});

    // On edit screen, if user left key/headers empty, decrypt stored encrypted secrets server-side (never returned).
    if (input.providerKey && (!apiKey || Object.keys(customHeaders).length === 0)) {
      const store = getStore();
      const existing = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
      if (existing) {
        if (!apiKey) apiKey = decryptProviderApiKey(existing.encrypted_api_key, key);
        if (Object.keys(customHeaders).length === 0) customHeaders = decryptProviderHeaders(existing.encrypted_headers, key);
      }
    }

    const adapter = new OpenAICompatibleAdapter({
      provider_key: key,
      display_name: key,
      provider_type: "openai_compatible",
      base_url: baseUrl,
      api_key: apiKey,
      custom_headers: customHeaders,
      timeout_ms: 20_000,
      max_retries: 0,
    });

    if (input.action === "fetch_models") {
      const started = Date.now();
      const models = await adapter.listModels();
      return jsonOk({ ok: true, models, latencyMs: Date.now() - started });
    }

    const result = await adapter.testConnection();
    return jsonOk({ result });
  } catch (error) {
    if (error instanceof ProviderError) {
      return handleApiError(new AppError("PROVIDER_ERROR", error.message, 502, { code: error.code }));
    }
    return handleApiError(error);
  }
}

