import { getStore, nowIso } from "@getlayers/db";
import { readEnv } from "@getlayers/shared/env";
import { AppError } from "@getlayers/shared";
import {
  CUSTOM_PROVIDER_PLAN_KEYS,
  ProviderError,
  envPresence,
  isAllowedProviderEnvVarName,
  isConfigured,
  listPlanPolicies,
  listProviderModels,
  recordProviderHealthEvent,
  runProviderHealthCheck,
  testProviderConnection,
  toPublicModelIdentifier,
  validateProviderBaseUrl,
  type CustomProviderConfig,
  type CustomProviderHealthEventRow,
  type CustomProviderPlanPolicy,
  type CustomProviderRuntimeDeps,
  type CustomProviderTestResult,
  type CustomProviderType,
} from "@getlayers/custom-model-providers";
import { ensureCustomProviderSeeds } from "./bootstrap";
import {
  decryptProviderApiKey,
  decryptProviderHeaders,
  encryptProviderSecret,
  maskKeyLast4,
  sanitizeCustomHeaders,
} from "./vault";

const ADMIN_ACTIONS = [
  "created",
  "updated",
  "deleted",
  "enabled",
  "disabled",
  "plan_policy_changed",
  "test_connection_run",
  "health_check_run",
] as const;
type AdminAction = (typeof ADMIN_ACTIONS)[number];

export interface CustomProviderServiceDeps extends CustomProviderRuntimeDeps {
  envLookup?: (name: string) => string | undefined;
}

function envOf(deps?: CustomProviderServiceDeps) {
  return deps?.envLookup ?? readEnv;
}

function mapProviderError(error: unknown, providerKey?: string): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof ProviderError) {
    if (error.code === "BASE_URL_BLOCKED") {
      return new AppError("EGRESS_DENIED", error.message, 403, { code: error.code, providerKey: error.providerKey });
    }
    if (error.code === "BASE_URL_INVALID") {
      return new AppError("VALIDATION_ERROR", error.message, 400, { code: error.code, providerKey: error.providerKey });
    }
    if (error.code === "API_KEY_MISSING") {
      return new AppError("PROVIDER_NOT_CONFIGURED", error.message, 409, { code: error.code, providerKey: error.providerKey });
    }
    return new AppError("PROVIDER_ERROR", error.message, 502, { code: error.code, providerKey: error.providerKey });
  }
  const message = error instanceof Error ? error.message : "Custom provider request failed.";
  return new AppError("PROVIDER_ERROR", message.slice(0, 300), 502, providerKey ? { providerKey } : undefined);
}

function validateProviderKey(value: string): string {
  const key = String(value ?? "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,48}$/.test(key)) {
    throw new AppError("VALIDATION_ERROR", "Provider key must be 2-49 lowercase letters, numbers, underscores or hyphens.", 400);
  }
  return key;
}

export const CUSTOM_PROVIDER_ENV_ALLOWLIST = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_AI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "TOGETHER_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "FIREWORKS_API_KEY",
  "PERPLEXITY_API_KEY",
  "CEREBRAS_API_KEY",
  "OLLAMA_API_KEY",
] as const;

const CORE_ENV_ALLOWED_HOSTS: Readonly<Record<string, readonly string[]>> = {
  OPENAI_API_KEY: ["api.openai.com"],
  ANTHROPIC_API_KEY: ["api.anthropic.com"],
  GOOGLE_AI_API_KEY: ["generativelanguage.googleapis.com"],
  OPENROUTER_API_KEY: ["openrouter.ai"],
  GROQ_API_KEY: ["api.groq.com"],
  TOGETHER_API_KEY: ["api.together.xyz"],
  DEEPSEEK_API_KEY: ["api.deepseek.com"],
  XAI_API_KEY: ["api.x.ai"],
  FIREWORKS_API_KEY: ["api.fireworks.ai"],
  PERPLEXITY_API_KEY: ["api.perplexity.ai"],
  CEREBRAS_API_KEY: ["api.cerebras.ai"],
};

function assertEnvKeyAllowedForBaseUrl(envVar: string, baseUrl: string, providerKey: string): void {
  const allowedHosts = CORE_ENV_ALLOWED_HOSTS[envVar];
  if (!allowedHosts) return;
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase().replace(/\.+$/, "");
  } catch {
    throw new AppError("VALIDATION_ERROR", "Provider base URL is invalid.", 400, { providerKey });
  }
  if (!allowedHosts.includes(host)) {
    throw new AppError(
      "EGRESS_DENIED",
      `Core credential ${envVar} cannot be sent to host "${host}".`,
      403,
      { code: "CORE_KEY_HOST_MISMATCH", providerKey, envVar, host },
    );
  }
}

function validateEnvVarName(value: string): string {
  const name = String(value ?? "").trim();
  if (!isAllowedProviderEnvVarName(name)) {
    throw new AppError(
      "VALIDATION_ERROR",
      "API key env var must be a supported provider credential variable or a custom *_API_KEY name (for example TOKENROUTER_API_KEY).",
      400,
      { allowed: CUSTOM_PROVIDER_ENV_ALLOWLIST },
    );
  }
  return name;
}

function sanitizeCapabilities(value: unknown): Record<string, unknown> {
  const input = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const key of ["tool_calling", "streaming", "vision"]) {
    if (input[key] !== undefined) out[key] = input[key] === true;
  }
  if (input.max_context !== undefined) {
    const parsed = Number(input.max_context);
    if (Number.isFinite(parsed) && parsed >= 1000 && parsed <= 10_000_000) out.max_context = Math.trunc(parsed);
  }
  return out;
}

function sanitizeModels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const model = String(raw ?? "").trim();
    if (!model || model.length > 160 || seen.has(model)) continue;
    seen.add(model);
    out.push(model);
    if (out.length >= 200) break;
  }
  return out;
}

function validateBaseUrlOrThrow(baseUrl: string, providerKey: string): string {
  try {
    return validateProviderBaseUrl(baseUrl, providerKey);
  } catch (error) {
    throw mapProviderError(error, providerKey);
  }
}

function sanitizeModelMetadata(value: unknown): Record<string, { name?: string; reasoning?: boolean; image?: boolean }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, { name?: string; reasoning?: boolean; image?: boolean }> = {};
  for (const [id, meta] of Object.entries(value as Record<string, unknown>)) {
    const cleanId = id.trim();
    if (!cleanId || cleanId.length > 160 || !meta || typeof meta !== "object") continue;
    const rec = meta as Record<string, unknown>;
    out[cleanId] = {
      ...(typeof rec.name === "string" && rec.name.trim() ? { name: rec.name.trim().slice(0, 120) } : {}),
      reasoning: rec.reasoning === true,
      image: rec.image === true,
    };
  }
  return out;
}

function providerConfig(row: Record<string, unknown>, options: { decrypt?: boolean } = {}): CustomProviderConfig {
  const key = String(row.provider_key);
  const envVar = typeof row.api_key_env_var === "string" && row.api_key_env_var.trim() ? row.api_key_env_var.trim() : null;
  const encKey = typeof row.encrypted_api_key === "string" ? row.encrypted_api_key : null;
  const encHeaders = typeof row.encrypted_headers === "string" ? row.encrypted_headers : null;
  return {
    ...(typeof row.id === "string" ? { id: row.id } : {}),
    provider_key: key,
    display_name: String(row.display_name),
    provider_type: (row.provider_type ?? "openai_compatible") as CustomProviderType,
    base_url: String(row.base_url),
    api_key_env_var: envVar,
    api_key_last4: typeof row.api_key_last4 === "string" ? row.api_key_last4 : null,
    custom_headers_keys: Array.isArray(row.custom_headers_keys) ? row.custom_headers_keys.map(String) : [],
    model_metadata: sanitizeModelMetadata(row.model_metadata),
    ...(options.decrypt ? {
      api_key: decryptProviderApiKey(encKey, key),
      custom_headers: decryptProviderHeaders(encHeaders, key),
    } : {}),
    default_model_id: typeof row.default_model_id === "string" ? row.default_model_id : null,
    models_available: Array.isArray(row.models_available) ? row.models_available.map(String) : [],
    capabilities: row.capabilities && typeof row.capabilities === "object" ? (row.capabilities as Record<string, unknown>) : {},
    is_enabled: row.is_enabled === true,
    is_default_fallback: row.is_default_fallback === true,
    health_status: (row.health_status ?? "unknown") as NonNullable<CustomProviderConfig["health_status"]>,
    last_health_check_at: typeof row.last_health_check_at === "string" ? row.last_health_check_at : null,
    timeout_ms: Number(row.timeout_ms ?? 60_000),
    max_retries: Number(row.max_retries ?? 2),
    notes: typeof row.notes === "string" ? row.notes : null,
    created_by: typeof row.created_by === "string" ? row.created_by : null,
    ...(typeof row.created_at === "string" ? { created_at: row.created_at } : {}),
    ...(typeof row.updated_at === "string" ? { updated_at: row.updated_at } : {}),
  };
}

/** Admin-safe projection: env var NAME + masked last4 presence only, NEVER raw keys or header values. */
export function projectCustomProvider(row: Record<string, unknown>, deps?: CustomProviderServiceDeps): Record<string, unknown> {
  const config = providerConfig(row, { decrypt: false });
  const env = envOf(deps);
  const hasStoredKey = typeof row.encrypted_api_key === "string" && row.encrypted_api_key.trim().length > 0;
  const hasStoredHeaders = Array.isArray(row.custom_headers_keys) && row.custom_headers_keys.length > 0;
  const envVarName = config.api_key_env_var ?? "";
  const envVarConfigured = envVarName ? isConfigured(envVarName, env) : false;
  const configured = hasStoredKey || envVarConfigured || hasStoredHeaders;
  const models = sanitizeModels(config.models_available);
  return {
    id: row.id ?? null,
    providerKey: config.provider_key,
    provider_key: config.provider_key,
    displayName: config.display_name,
    display_name: config.display_name,
    providerType: config.provider_type,
    provider_type: config.provider_type,
    baseUrl: config.base_url,
    base_url: config.base_url,
    apiKeyEnvVar: envVarName,
    api_key_env_var: envVarName,
    hasStoredKey,
    apiKeyLast4: config.api_key_last4 ?? null,
    customHeadersKeys: config.custom_headers_keys ?? [],
    modelMetadata: config.model_metadata ?? {},
    envConfigured: configured,
    env_configured: configured,
    envStatus: configured ? "configured" : "not_configured",
    envPresence: { name: envVarName || "vault", configured },
    defaultModelId: config.default_model_id ?? null,
    default_model_id: config.default_model_id ?? null,
    modelsAvailable: models,
    models_available: models,
    modelsCount: models.length,
    capabilities: config.capabilities ?? {},
    isEnabled: config.is_enabled === true,
    is_enabled: config.is_enabled === true,
    isDefaultFallback: config.is_default_fallback === true,
    is_default_fallback: config.is_default_fallback === true,
    healthStatus: config.health_status ?? "unknown",
    health_status: config.health_status ?? "unknown",
    lastHealthCheckAt: config.last_health_check_at ?? null,
    last_health_check_at: config.last_health_check_at ?? null,
    timeoutMs: config.timeout_ms ?? 60_000,
    timeout_ms: config.timeout_ms ?? 60_000,
    maxRetries: config.max_retries ?? 2,
    max_retries: config.max_retries ?? 2,
    notes: config.notes ?? null,
    createdAt: config.created_at ?? row.created_at ?? null,
    updatedAt: config.updated_at ?? row.updated_at ?? null,
  };
}

async function writeAdminEvent(input: {
  providerKey: string;
  action: AdminAction;
  actorUserId: string | null;
  details?: Record<string, unknown>;
  auditAction?: string;
  reason?: string | null;
  orgId?: string | null;
}): Promise<void> {
  const store = getStore();
  if (!ADMIN_ACTIONS.includes(input.action)) throw new AppError("VALIDATION_ERROR", "Unknown custom provider admin action.", 400);
  await store.insertRow("custom_provider_admin_events", {
    provider_key: input.providerKey,
    action: input.action,
    actor_user_id: input.actorUserId,
    details: { ...(input.details ?? {}), ...(input.reason ? { reason: input.reason } : {}) },
  });
  await store.writeAudit({
    org_id: input.orgId ?? null,
    actor_user_id: input.actorUserId,
    action: input.auditAction ?? `admin.custom_provider.${input.action}`,
    resource_type: "custom_model_provider",
    resource_id: input.providerKey,
    metadata: { ...(input.details ?? {}), ...(input.reason ? { reason: input.reason } : {}) },
  });
}

export async function listCustomProvidersAdmin(deps?: CustomProviderServiceDeps): Promise<{ providers: Array<Record<string, unknown>>; envCatalog: Array<{ name: string; configured: boolean }> }> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("custom_model_providers", {}, { orderBy: "created_at", ascending: true, limit: 200 });
  const env = envOf(deps);
  return {
    providers: rows.map((row) => projectCustomProvider(row, deps)),
    envCatalog: envPresence(["GROQ_API_KEY", "TOGETHER_API_KEY", "DEEPSEEK_API_KEY", "XAI_API_KEY", "FIREWORKS_API_KEY", "PERPLEXITY_API_KEY", "CEREBRAS_API_KEY", "OLLAMA_BASE_URL", "OLLAMA_API_KEY"], env),
  };
}

export async function getCustomProviderAdmin(providerKey: string, deps?: CustomProviderServiceDeps): Promise<{
  provider: Record<string, unknown>;
  planPolicies: CustomProviderPlanPolicy[];
  recentHealthEvents: CustomProviderHealthEventRow[];
  models: string[];
}> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const key = validateProviderKey(providerKey);
  const row = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
  if (!row) throw new AppError("NOT_FOUND", "Custom model provider not found.", 404);
  const [planPolicies, recentHealthEvents] = await Promise.all([
    listPlanPolicies(key, store),
    store.list<CustomProviderHealthEventRow>("custom_provider_health_events", { provider_key: key }, { orderBy: "created_at", ascending: false, limit: 20 }),
  ]);
  return {
    provider: projectCustomProvider(row, deps),
    planPolicies,
    recentHealthEvents,
    models: sanitizeModels(row.models_available),
  };
}

export async function createCustomProvider(input: {
  actorUserId: string | null;
  providerKey: string;
  displayName: string;
  providerType?: CustomProviderType;
  baseUrl: string;
  apiKeyEnvVar?: string | null;
  apiKey?: string | null;
  customHeaders?: Record<string, string> | null;
  modelMetadata?: Record<string, { name?: string; reasoning?: boolean; image?: boolean }> | null;
  defaultModelId?: string | null;
  modelsAvailable?: string[];
  capabilities?: Record<string, unknown>;
  isEnabled?: boolean;
  isDefaultFallback?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  notes?: string | null;
  reason?: string | null;
  deps?: CustomProviderServiceDeps;
}): Promise<Record<string, unknown>> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const providerKey = validateProviderKey(input.providerKey);
  const displayName = String(input.displayName ?? "").trim();
  if (displayName.length < 1 || displayName.length > 80) throw new AppError("VALIDATION_ERROR", "Display name is required (max 80 chars).", 400);
  const providerType = input.providerType ?? "openai_compatible";
  if (!["openai_compatible", "anthropic_compatible", "custom"].includes(providerType)) {
    throw new AppError("VALIDATION_ERROR", "Unknown provider type.", 400);
  }
  const baseUrl = validateBaseUrlOrThrow(input.baseUrl, providerKey);
  const rawEnvVar = typeof input.apiKeyEnvVar === "string" ? input.apiKeyEnvVar.trim() : "";
  const apiKeyEnvVar = rawEnvVar ? validateEnvVarName(rawEnvVar) : null;
  const rawApiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const cleanHeaders = sanitizeCustomHeaders(input.customHeaders ?? {});
  const headerKeys = Object.keys(cleanHeaders);
  if (apiKeyEnvVar && !rawApiKey) {
    assertEnvKeyAllowedForBaseUrl(apiKeyEnvVar, baseUrl, providerKey);
  }
  const env = envOf(input.deps);
  const hasAnyAuth = Boolean(rawApiKey) || headerKeys.length > 0 || (apiKeyEnvVar ? isConfigured(apiKeyEnvVar, env) : false);
  if (input.isEnabled === true && !hasAnyAuth) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", `Cannot enable ${providerKey}: add an API key, custom auth header, or configured env var.`, 409, { code: "PROVIDER_NOT_CONFIGURED" });
  }
  const duplicate = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: providerKey });
  if (duplicate) throw new AppError("CONFLICT", `Custom provider "${providerKey}" already exists.`, 409);
  const encryptedApiKey = rawApiKey ? encryptProviderSecret(rawApiKey, providerKey, "api_key") : null;
  const apiKeyLast4 = rawApiKey ? maskKeyLast4(rawApiKey) : null;
  const encryptedHeaders = headerKeys.length > 0 ? encryptProviderSecret(JSON.stringify(cleanHeaders), providerKey, "headers") : null;
  const modelMetadata = sanitizeModelMetadata(input.modelMetadata ?? {});
  const timeoutMs = Number.isFinite(input.timeoutMs) ? Math.min(Math.max(Math.trunc(Number(input.timeoutMs)), 1000), 600_000) : 60_000;
  const maxRetries = Number.isFinite(input.maxRetries) ? Math.min(Math.max(Math.trunc(Number(input.maxRetries)), 0), 5) : 2;
  const now = nowIso();
  const row = await store.insertRow("custom_model_providers", {
    provider_key: providerKey,
    display_name: displayName,
    provider_type: providerType,
    base_url: baseUrl,
    api_key_env_var: apiKeyEnvVar,
    encrypted_api_key: encryptedApiKey,
    api_key_last4: apiKeyLast4,
    encrypted_headers: encryptedHeaders,
    custom_headers_keys: headerKeys,
    model_metadata: modelMetadata,
    default_model_id: input.defaultModelId?.trim() || null,
    models_available: sanitizeModels(input.modelsAvailable ?? (input.defaultModelId ? [input.defaultModelId] : [])),
    capabilities: sanitizeCapabilities(input.capabilities),
    is_enabled: input.isEnabled === true,
    is_default_fallback: input.isDefaultFallback === true,
    health_status: "unknown",
    last_health_check_at: null,
    timeout_ms: timeoutMs,
    max_retries: maxRetries,
    notes: input.notes?.trim().slice(0, 1000) || null,
    created_by: input.actorUserId,
    updated_at: now,
    created_at: now,
  });
  // Default plan gating: Pro/Plus/Enterprise allowed; Free/Starter denied until admin edits the matrix.
  for (const plan of CUSTOM_PROVIDER_PLAN_KEYS) {
    await store.insertRow("custom_provider_plan_policies", {
      provider_key: providerKey,
      plan_key: plan,
      is_allowed: plan === "pro" || plan === "plus" || plan === "enterprise",
      max_requests_per_month: null,
      max_tokens_per_request: null,
      allowed_model_ids: [],
      created_at: now,
      updated_at: now,
    });
  }
  await writeAdminEvent({
    providerKey,
    action: "created",
    actorUserId: input.actorUserId,
    details: { displayName, baseUrl, apiKeyEnvVar, providerType },
    reason: input.reason ?? null,
  });
  return projectCustomProvider(row, input.deps);
}

export async function updateCustomProvider(input: {
  actorUserId: string | null;
  providerKey: string;
  patch: {
    displayName?: string | undefined;
    providerType?: CustomProviderType | undefined;
    baseUrl?: string | undefined;
    apiKeyEnvVar?: string | null | undefined;
    apiKey?: string | null | undefined;
    clearApiKey?: boolean | undefined;
    customHeaders?: Record<string, string> | null | undefined;
    clearHeaders?: boolean | undefined;
    modelMetadata?: Record<string, { name?: string | undefined; reasoning?: boolean | undefined; image?: boolean | undefined }> | null | undefined;
    defaultModelId?: string | null | undefined;
    modelsAvailable?: string[] | undefined;
    capabilities?: Record<string, unknown> | undefined;
    isEnabled?: boolean | undefined;
    isDefaultFallback?: boolean | undefined;
    timeoutMs?: number | undefined;
    maxRetries?: number | undefined;
    notes?: string | null | undefined;
  };
  reason?: string | null;
  deps?: CustomProviderServiceDeps;
}): Promise<Record<string, unknown>> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const key = validateProviderKey(input.providerKey);
  const existing = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
  if (!existing) throw new AppError("NOT_FOUND", "Custom model provider not found.", 404);
  const env = envOf(input.deps);
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (input.patch.displayName !== undefined) {
    const name = input.patch.displayName.trim();
    if (name.length < 1 || name.length > 80) throw new AppError("VALIDATION_ERROR", "Display name is required (max 80 chars).", 400);
    patch.display_name = name;
  }
  if (input.patch.providerType !== undefined) {
    if (!["openai_compatible", "anthropic_compatible", "custom"].includes(input.patch.providerType)) throw new AppError("VALIDATION_ERROR", "Unknown provider type.", 400);
    patch.provider_type = input.patch.providerType;
  }
  if (input.patch.baseUrl !== undefined) patch.base_url = validateBaseUrlOrThrow(input.patch.baseUrl, key);
  if (input.patch.apiKeyEnvVar !== undefined) {
    const cleanedEnv = typeof input.patch.apiKeyEnvVar === "string" ? input.patch.apiKeyEnvVar.trim() : "";
    patch.api_key_env_var = cleanedEnv ? validateEnvVarName(cleanedEnv) : null;
  }
  if (input.patch.clearApiKey === true) {
    patch.encrypted_api_key = null;
    patch.api_key_last4 = null;
  } else if (typeof input.patch.apiKey === "string" && input.patch.apiKey.trim()) {
    const secret = input.patch.apiKey.trim();
    patch.encrypted_api_key = encryptProviderSecret(secret, key, "api_key");
    patch.api_key_last4 = maskKeyLast4(secret);
  }
  if (input.patch.clearHeaders === true) {
    patch.encrypted_headers = null;
    patch.custom_headers_keys = [];
  } else if (input.patch.customHeaders !== undefined && input.patch.customHeaders !== null) {
    const cleanHeaders = sanitizeCustomHeaders(input.patch.customHeaders);
    const headerKeys = Object.keys(cleanHeaders);
    patch.encrypted_headers = headerKeys.length > 0 ? encryptProviderSecret(JSON.stringify(cleanHeaders), key, "headers") : null;
    patch.custom_headers_keys = headerKeys;
  }
  if (input.patch.modelMetadata !== undefined) {
    patch.model_metadata = sanitizeModelMetadata(input.patch.modelMetadata ?? {});
  }
  if (input.patch.defaultModelId !== undefined) patch.default_model_id = input.patch.defaultModelId?.trim() || null;
  if (input.patch.modelsAvailable !== undefined) patch.models_available = sanitizeModels(input.patch.modelsAvailable);
  if (input.patch.capabilities !== undefined) patch.capabilities = sanitizeCapabilities(input.patch.capabilities);
  const nextHasStoredKey = patch.encrypted_api_key !== undefined
    ? Boolean(patch.encrypted_api_key)
    : Boolean(existing.encrypted_api_key);
  const nextHasHeaders = patch.custom_headers_keys !== undefined
    ? Array.isArray(patch.custom_headers_keys) && patch.custom_headers_keys.length > 0
    : Array.isArray(existing.custom_headers_keys) && existing.custom_headers_keys.length > 0;
  const effectiveBaseUrl = String(patch.base_url ?? existing.base_url);
  const effectiveEnvVar = patch.api_key_env_var !== undefined
    ? (typeof patch.api_key_env_var === "string" ? patch.api_key_env_var : "")
    : (typeof existing.api_key_env_var === "string" ? existing.api_key_env_var : "");
  const effectiveEnvConfigured = effectiveEnvVar ? isConfigured(effectiveEnvVar, env) : false;
  if (input.patch.isEnabled === true && !nextHasStoredKey && !nextHasHeaders && !effectiveEnvConfigured) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", `Cannot enable ${key}: add an API key, custom auth header, or configured env var.`, 409, { code: "PROVIDER_NOT_CONFIGURED" });
  }
  if (input.patch.isEnabled !== undefined) patch.is_enabled = input.patch.isEnabled;
  if (input.patch.isDefaultFallback !== undefined) patch.is_default_fallback = input.patch.isDefaultFallback;
  if (input.patch.timeoutMs !== undefined) patch.timeout_ms = Number.isFinite(input.patch.timeoutMs) ? Math.min(Math.max(Math.trunc(Number(input.patch.timeoutMs)), 1000), 600_000) : 60_000;
  if (input.patch.maxRetries !== undefined) patch.max_retries = Number.isFinite(input.patch.maxRetries) ? Math.min(Math.max(Math.trunc(Number(input.patch.maxRetries)), 0), 5) : 2;
  if (input.patch.notes !== undefined) patch.notes = input.patch.notes?.trim().slice(0, 1000) || null;

  if (effectiveEnvVar && !nextHasStoredKey) {
    assertEnvKeyAllowedForBaseUrl(effectiveEnvVar, effectiveBaseUrl, key);
  }
  const endpointChanged = patch.base_url !== undefined && String(patch.base_url) !== String(existing.base_url);
  const envVarChanged = patch.api_key_env_var !== undefined && String(patch.api_key_env_var ?? "") !== String(existing.api_key_env_var ?? "");
  const wasEnabled = existing.is_enabled === true;
  if (wasEnabled && (endpointChanged || envVarChanged)) {
    if (!nextHasStoredKey && !nextHasHeaders && !effectiveEnvConfigured) {
      throw new AppError("PROVIDER_NOT_CONFIGURED", `Cannot update ${key}: no credential configured.`, 409, { code: "PROVIDER_NOT_CONFIGURED" });
    }
    // Force re-verification before forwarding credentials to a changed endpoint/key.
    patch.is_enabled = false;
    patch.health_status = "unknown";
  }
  const nowEnabled = patch.is_enabled !== undefined ? patch.is_enabled === true : wasEnabled;
  const updated = (await store.updateRows("custom_model_providers", { id: existing.id }, patch))[0] ?? existing;
  const action: AdminAction = patch.is_enabled !== undefined && wasEnabled !== nowEnabled ? (nowEnabled ? "enabled" : "disabled") : "updated";
  await writeAdminEvent({
    providerKey: key,
    action,
    actorUserId: input.actorUserId,
    details: { fields: Object.keys(patch).filter((field) => field !== "updated_at"), ...(patch.is_default_fallback !== undefined ? { isDefaultFallback: patch.is_default_fallback } : {}) },
    reason: input.reason ?? null,
  });
  let projected = updated;
  if (input.patch.isEnabled === true && patch.is_enabled === true && !wasEnabled) {
    // Require health check to pass before leaving a newly enabled provider active.
    try {
      const check = await runCustomProviderHealthCheck({ providerKey: key, actorUserId: input.actorUserId, ...(input.deps ? { deps: input.deps } : {}) });
      if (check.ok !== true) {
        await store.updateRows("custom_model_providers", { id: existing.id }, { is_enabled: false, updated_at: nowIso() });
      }
      const refreshed = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
      if (refreshed) projected = refreshed;
    } catch {
      await store.updateRows("custom_model_providers", { id: existing.id }, { is_enabled: false, updated_at: nowIso() });
      const refreshed = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
      if (refreshed) projected = refreshed;
    }
  }
  return projectCustomProvider(projected, input.deps);
}

export async function deleteCustomProvider(input: { actorUserId: string | null; providerKey: string; reason?: string | null }): Promise<{ deleted: true; providerKey: string }> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const key = validateProviderKey(input.providerKey);
  const existing = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
  if (!existing) throw new AppError("NOT_FOUND", "Custom model provider not found.", 404);
  await store.deleteRows("custom_provider_plan_policies", { provider_key: key });
  await store.deleteRows("custom_provider_health_events", { provider_key: key });
  await store.deleteRows("custom_provider_usage_events", { provider_key: key });
  await store.deleteRows("custom_model_providers", { id: existing.id });
  await writeAdminEvent({ providerKey: key, action: "deleted", actorUserId: input.actorUserId, details: { displayName: existing.display_name }, reason: input.reason ?? null });
  return { deleted: true, providerKey: key };
}

export async function updateCustomProviderPlanPolicies(input: {
  actorUserId: string | null;
  providerKey: string;
  policies: Array<{
    planKey: string;
    isAllowed: boolean;
    maxRequestsPerMonth?: number | null | undefined;
    maxTokensPerRequest?: number | null | undefined;
    allowedModelIds?: string[] | undefined;
  }>;
  reason: string;
}): Promise<{ providerKey: string; planPolicies: CustomProviderPlanPolicy[] }> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const key = validateProviderKey(input.providerKey);
  const existing = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
  if (!existing) throw new AppError("NOT_FOUND", "Custom model provider not found.", 404);
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 4) throw new AppError("VALIDATION_ERROR", "A reason of at least 4 characters is required to change plan policies.", 400);
  const now = nowIso();
  const allowedPlanKeys = new Set(["free", "starter", "pro", "plus", "enterprise"]);
  for (const item of input.policies) {
    const planKey = String(item.planKey ?? "").trim().toLowerCase() === "business" ? "plus" : String(item.planKey ?? "").trim().toLowerCase();
    if (!allowedPlanKeys.has(planKey)) throw new AppError("VALIDATION_ERROR", `Unknown plan key "${item.planKey}".`, 400);
    const maxRequests = item.maxRequestsPerMonth ?? null;
    const maxTokens = item.maxTokensPerRequest ?? null;
    if (maxRequests !== null && (!Number.isFinite(maxRequests) || maxRequests < 0)) throw new AppError("VALIDATION_ERROR", "maxRequestsPerMonth must be non-negative.", 400);
    if (maxTokens !== null && (!Number.isFinite(maxTokens) || maxTokens < 1)) throw new AppError("VALIDATION_ERROR", "maxTokensPerRequest must be at least 1.", 400);
    const allowedModels = sanitizeModels(item.allowedModelIds ?? []);
    const existingRow = await store.getOne<Record<string, unknown>>("custom_provider_plan_policies", { provider_key: key, plan_key: planKey });
    const payload = {
      provider_key: key,
      plan_key: planKey,
      is_allowed: item.isAllowed === true,
      max_requests_per_month: maxRequests === null ? null : Math.trunc(maxRequests),
      max_tokens_per_request: maxTokens === null ? null : Math.trunc(maxTokens),
      allowed_model_ids: allowedModels,
      updated_at: now,
    };
    if (existingRow) await store.updateRows("custom_provider_plan_policies", { id: existingRow.id }, payload);
    else await store.insertRow("custom_provider_plan_policies", { ...payload, created_at: now });
  }
  const planPolicies = await listPlanPolicies(key, store);
  await writeAdminEvent({
    providerKey: key,
    action: "plan_policy_changed",
    actorUserId: input.actorUserId,
    details: { policies: planPolicies.map((policy) => ({ planKey: policy.plan_key, isAllowed: policy.is_allowed, maxRequestsPerMonth: policy.max_requests_per_month ?? null, maxTokensPerRequest: policy.max_tokens_per_request ?? null, allowedModelIds: policy.allowed_model_ids ?? [] })) },
    reason,
  });
  return { providerKey: key, planPolicies };
}

export async function testCustomProviderConnection(input: {
  actorUserId: string | null;
  providerKey: string;
  reason?: string | null;
  deps?: CustomProviderServiceDeps;
}): Promise<{ providerKey: string; result: CustomProviderTestResult; healthEventId: string | null }> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const key = validateProviderKey(input.providerKey);
  const row = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
  if (!row) throw new AppError("NOT_FOUND", "Custom model provider not found.", 404);
  const config = providerConfig(row, { decrypt: true });
  if (config.api_key_env_var && !config.api_key) assertEnvKeyAllowedForBaseUrl(config.api_key_env_var, config.base_url, key);
  const result = await testProviderConnection(config, input.deps);
  const event = await recordProviderHealthEvent({
    provider_key: key,
    event_type: "test_connection",
    success: result.ok,
    latency_ms: Math.round(result.latencyMs),
    http_status: result.httpStatus ?? null,
    error_code: result.errorCode ?? null,
    error_message: result.error ?? null,
    metadata: { actorUserId: input.actorUserId },
  }, store);
  const now = nowIso();
  const status = result.ok ? "healthy" : "down";
  await store.updateRows("custom_model_providers", { id: row.id }, { health_status: status, last_health_check_at: now, updated_at: now });
  await writeAdminEvent({
    providerKey: key,
    action: "test_connection_run",
    actorUserId: input.actorUserId,
    details: { ok: result.ok, latencyMs: Math.round(result.latencyMs), httpStatus: result.httpStatus ?? null, errorCode: result.errorCode ?? null },
    reason: input.reason ?? null,
  });
  return { providerKey: key, result, healthEventId: event.id !== undefined ? String(event.id) : null };
}

export async function fetchCustomProviderModels(input: {
  actorUserId: string | null;
  providerKey: string;
  deps?: CustomProviderServiceDeps;
}): Promise<{ providerKey: string; models: string[]; latencyMs?: number; error?: string }> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const key = validateProviderKey(input.providerKey);
  const row = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
  if (!row) throw new AppError("NOT_FOUND", "Custom model provider not found.", 404);
  const config = providerConfig(row, { decrypt: true });
  if (config.api_key_env_var && !config.api_key) assertEnvKeyAllowedForBaseUrl(config.api_key_env_var, config.base_url, key);
  const started = Date.now();
  try {
    const models = await listProviderModels(config, input.deps);
    const latencyMs = Date.now() - started;
    await recordProviderHealthEvent({
      provider_key: key,
      event_type: "model_list",
      success: true,
      latency_ms: latencyMs,
      http_status: 200,
      error_code: null,
      error_message: null,
      metadata: { count: models.length, actorUserId: input.actorUserId },
    }, store);
    await writeAdminEvent({
      providerKey: key,
      action: "test_connection_run",
      actorUserId: input.actorUserId,
      details: { operation: "model_list", count: models.length, latencyMs },
    });
    return { providerKey: key, models, latencyMs };
  } catch (error) {
    const appError = mapProviderError(error, key);
    await recordProviderHealthEvent({
      provider_key: key,
      event_type: "model_list",
      success: false,
      latency_ms: Date.now() - started,
      http_status: error instanceof ProviderError ? error.httpStatus ?? null : null,
      error_code: error instanceof ProviderError ? error.code : appError.code,
      error_message: appError.message.slice(0, 500),
      metadata: { actorUserId: input.actorUserId },
    }, store);
    await writeAdminEvent({
      providerKey: key,
      action: "test_connection_run",
      actorUserId: input.actorUserId,
      details: { operation: "model_list", ok: false, errorCode: error instanceof ProviderError ? error.code : appError.code },
    });
    throw appError;
  }
}

export async function runCustomProviderHealthCheck(input: {
  providerKey: string;
  actorUserId?: string | null;
  deps?: CustomProviderServiceDeps;
}): Promise<Record<string, unknown>> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const key = validateProviderKey(input.providerKey);
  const row = await store.getOne<Record<string, unknown>>("custom_model_providers", { provider_key: key });
  if (!row) throw new AppError("NOT_FOUND", "Custom model provider not found.", 404);
  const config = providerConfig(row, { decrypt: true });
  if (config.api_key_env_var && !config.api_key) assertEnvKeyAllowedForBaseUrl(config.api_key_env_var, config.base_url, key);
  const outcome = await runProviderHealthCheck(config, input.deps);
  await recordProviderHealthEvent(outcome.event, store);
  const now = outcome.checkedAt;
  await store.updateRows("custom_model_providers", { id: row.id }, { health_status: outcome.status, last_health_check_at: now, updated_at: now });
  await writeAdminEvent({
    providerKey: key,
    action: "health_check_run",
    actorUserId: input.actorUserId ?? null,
    details: { status: outcome.status, latencyMs: Math.round(outcome.result.latencyMs), ok: outcome.result.ok, errorCode: outcome.result.errorCode ?? null },
  });
  return { providerKey: key, status: outcome.status, ok: outcome.result.ok, latencyMs: outcome.result.latencyMs };
}

export async function healthSweepCustomProviders(deps?: CustomProviderServiceDeps): Promise<{ checked: number; healthy: number; degraded: number; down: number; results: Array<Record<string, unknown>> }> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("custom_model_providers", { is_enabled: true }, { limit: 200 });
  let healthy = 0;
  let degraded = 0;
  let down = 0;
  const results: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    try {
      const result = await runCustomProviderHealthCheck({ providerKey: String(row.provider_key), actorUserId: null, ...(deps ? { deps } : {}) });
      const status = String(result.status);
      if (status === "healthy") healthy += 1;
      else if (status === "degraded") degraded += 1;
      else down += 1;
      results.push(result);
    } catch (error) {
      down += 1;
      results.push({ providerKey: row.provider_key, status: "down", error: error instanceof Error ? error.message.slice(0, 200) : "health check failed" });
    }
  }
  return { checked: rows.length, healthy, degraded, down, results };
}

export async function getCustomProviderHealthDashboard(): Promise<{
  providers: Array<Record<string, unknown>>;
  events: CustomProviderHealthEventRow[];
}> {
  await ensureCustomProviderSeeds();
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("custom_model_providers", {}, { orderBy: "created_at", ascending: true, limit: 200 });
  const allEvents = await store.list<CustomProviderHealthEventRow>("custom_provider_health_events", {}, { orderBy: "created_at", ascending: false, limit: 1000 });
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const providers = rows.map((row) => {
    const key = String(row.provider_key);
    const events = allEvents.filter((event) => String(event.provider_key) === key);
    const recent24 = events.filter((event) => Date.parse(String(event.created_at ?? 0)) >= since);
    const uptime24h = recent24.length > 0 ? Math.round((recent24.filter((event) => event.success === true).length / recent24.length) * 1000) / 10 : null;
    const projected = projectCustomProvider(row) as Record<string, unknown>;
    return {
      ...projected,
      uptime24h,
      recentEvents: events.slice(0, 10).map((event) => ({
        id: event.id ?? null,
        eventType: event.event_type,
        success: event.success === true,
        latencyMs: event.latency_ms ?? null,
        httpStatus: event.http_status ?? null,
        errorCode: event.error_code ?? null,
        errorMessage: event.error_message ?? null,
        createdAt: event.created_at ?? null,
      })),
    };
  });
  return { providers, events: allEvents.slice(0, 200) };
}

export { toPublicModelIdentifier };
