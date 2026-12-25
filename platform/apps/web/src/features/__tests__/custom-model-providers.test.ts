import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import {
  ProviderError,
  checkCustomProviderPlanPolicy,
  callProviderChatCompletion,
  resolveModelEndpoint,
  validateProviderBaseUrl,
  type FetchLike,
} from "@getlayers/custom-model-providers";
import {
  createCustomProvider,
  deleteCustomProvider,
  fetchCustomProviderModels,
  getCustomProviderAdmin,
  getCustomProviderHealthDashboard,
  healthSweepCustomProviders,
  listCustomProvidersAdmin,
  projectCustomProvider,
  runCustomProviderHealthCheck,
  testCustomProviderConnection,
  updateCustomProvider,
  updateCustomProviderPlanPolicies,
} from "@/features/custom-providers/admin";
import {
  ensureCustomProviderSeeds,
  resetCustomProviderSeedCacheForTests,
} from "@/features/custom-providers/bootstrap";
import {
  callCustomProviderWithUsage,
  listCustomStudioModels,
  parseCustomSelection,
  resolvePhase6FallbackModel,
  runCustomProviderAgentModel,
} from "@/features/custom-providers/runtime";
import { runAiEdit } from "@/lib/services/ai-pipeline";
import { invokeAgentModel } from "@/features/agent/model";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });

const SECRET = "gsk_live_super_secret_value_98765";
const LISTED_MODELS = ["llama-3.3-70b-versatile", "mixtral-8x7b-32768"];

let tempDir = "";
let baseDataFile: string | undefined;
const trackedEnv = new Map<string, string | undefined>();

function setEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (!trackedEnv.has(key)) trackedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function restoreTrackedEnv(): void {
  for (const [key, value] of trackedEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  trackedEnv.clear();
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

interface MockProviderState {
  failChat?: boolean;
  failAll?: boolean;
  calls: Array<{ url: string; method: string; body: string | null }>;
}

function createMockProviderFetch(state: MockProviderState): FetchLike {
  return async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : null;
    state.calls.push({ url, method, body });
    if (state.failAll) return jsonResponse({ error: `upstream unavailable for ${SECRET}` }, 503);
    if (url.endsWith("/models")) {
      return jsonResponse({ data: LISTED_MODELS.map((id) => ({ id })) });
    }
    if (url.endsWith("/chat/completions")) {
      if (state.failChat) return jsonResponse({ error: "chat upstream failed" }, 502);
      const parsed = body ? (JSON.parse(body) as { stream?: boolean }) : {};
      if (parsed.stream) {
        const sse = [
          "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"message\\\":\\\"ok\\\",\\\"operations\\\":[]}\"}}]}",
          "data: {\"choices\":[{\"delta\":{}}],\"finish_reason\":\"stop\"}",
          "data: [DONE]",
        ].join("\n");
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return jsonResponse({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ summary: "Created a component.", toolCalls: [{ tool: "files.create", args: { path: "src/New.tsx", content: "export function New() { return null; }" } }] }) } }],
        usage: { prompt_tokens: 21, completion_tokens: 13 },
      });
    }
    return jsonResponse({ ok: true });
  };
}

async function createOrg(plan: "free" | "pro" | "enterprise" = "pro", slug?: string): Promise<string> {
  const store = getStore();
  const id = `org-${randomUUID()}`;
  const now = new Date().toISOString();
  const orgSlug = slug ?? `spec-${id.slice(-8)}`;
  await store.insertRow("organizations", {
    id,
    clerk_org_id: null,
    name: `Org ${orgSlug}`,
    slug: orgSlug,
    plan,
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.materializeEntitlements(id, plan);
  return id;
}

async function setEffectivePlan(orgId: string, planKey: string): Promise<void> {
  const store = getStore();
  await store.insertRow("subscription_overrides", {
    org_id: orgId,
    plan_key: planKey,
    reason: "test effective plan override",
    expires_at: null,
  });
  invalidateFeaturePolicyCache();
}

function authFor(orgId: string, plan: "free" | "pro" | "enterprise" = "pro", overrides: Partial<AuthContext> = {}): AuthContext {
  const userId = overrides.userId ?? `user-${randomUUID().slice(0, 8)}`;
  return {
    userId,
    orgId,
    role: "owner",
    plan,
    email: `${userId}@example.test`,
    displayName: "Spec Tester",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
    ...overrides,
  };
}

async function createProject(orgId: string, userId: string): Promise<string> {
  const store = getStore();
  const templates = await store.listTemplates({ publishedOnly: true });
  const template = templates.find((tpl) => tpl.slug === "kova") ?? templates.find((tpl) => tpl.tier === "free") ?? templates[0];
  if (!template) throw new Error("No template available for test project");
  const project = await store.createProjectFromTemplate({ orgId, userId, templateId: template.id, name: `Spec project ${randomUUID().slice(0, 6)}` });
  return project.id;
}

async function createEnabledGroqProvider(providerKey = "groq") {
  await createCustomProvider({
    actorUserId: "admin-test",
    providerKey,
    displayName: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKeyEnvVar: "GROQ_API_KEY",
    defaultModelId: "llama-3.3-70b-versatile",
    modelsAvailable: LISTED_MODELS,
    capabilities: { tool_calling: true, streaming: true },
    isEnabled: true,
    deps: { fetchImpl: createMockProviderFetch({ calls: [] }), envLookup: () => SECRET },
  });
}

async function auditFor(providerKey: string): Promise<Array<Record<string, unknown>>> {
  return getStore().list<Record<string, unknown>>("audit_logs", { resource_type: "custom_model_provider", resource_id: providerKey }, { limit: 200 });
}

async function adminEventsFor(providerKey: string): Promise<Array<Record<string, unknown>>> {
  return getStore().list<Record<string, unknown>>("custom_provider_admin_events", { provider_key: providerKey }, { limit: 200 });
}

beforeAll(async () => {
  baseDataFile = process.env.LOCAL_DATA_FILE;
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-custom-providers-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  for (const key of [
    "GROQ_API_KEY", "TOGETHER_API_KEY", "DEEPSEEK_API_KEY", "XAI_API_KEY", "FIREWORKS_API_KEY",
    "PERPLEXITY_API_KEY", "CEREBRAS_API_KEY", "OLLAMA_BASE_URL", "OLLAMA_API_KEY",
  ]) {
    delete process.env[key];
  }
  await ensureExtensionSeed();
  await ensureAgentSeed();
  await ensureCustomProviderSeeds();
});

afterAll(() => {
  restoreTrackedEnv();
  resetCustomProviderSeedCacheForTests();
  if (baseDataFile === undefined) delete process.env.LOCAL_DATA_FILE;
  else process.env.LOCAL_DATA_FILE = baseDataFile;
  delete process.env.ALLOW_DEMO_MODE;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  setEnv({ GROQ_API_KEY: SECRET });
});

describe("custom provider admin CRUD, events and secret handling", () => {
  it("creates, reads, updates and deletes providers with both admin events and audit logs", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    const created = await createCustomProvider({
      actorUserId: "admin-1",
      providerKey: "crudgroq",
      displayName: "Groq CRUD",
      baseUrl: "https://api.groq.com/openai/v1/",
      apiKeyEnvVar: "GROQ_API_KEY",
      defaultModelId: "llama-3.3-70b-versatile",
      modelsAvailable: ["llama-3.3-70b-versatile"],
      reason: "add provider for tests",
    });
    expect(created.providerKey).toBe("crudgroq");
    expect(created.envConfigured).toBe(true);
    expect(created.envStatus).toBe("configured");
    expect(created.baseUrl).toBe("https://api.groq.com/openai/v1");
    expect(JSON.stringify(created)).not.toContain(SECRET);
    expect(JSON.stringify(await listCustomProvidersAdmin())).not.toContain(SECRET);

    // Default matrix: pro/plus/enterprise allowed; free/starter denied.
    expect(await checkCustomProviderPlanPolicy({ providerKey: "crudgroq", plan: "free", modelId: "llama-3.3-70b-versatile" })).toMatchObject({ allowed: false, reason: "PLAN_NOT_ALLOWED" });
    expect(await checkCustomProviderPlanPolicy({ providerKey: "crudgroq", plan: "pro", modelId: "llama-3.3-70b-versatile" })).toMatchObject({ allowed: true });
    expect(await checkCustomProviderPlanPolicy({ providerKey: "crudgroq", plan: "business", modelId: "llama-3.3-70b-versatile" })).toMatchObject({ allowed: true });

    const rawRow = await getStore().getOne<Record<string, unknown>>("custom_model_providers", { provider_key: "crudgroq" });
    expect(rawRow).toBeTruthy();
    expect(JSON.stringify(rawRow)).not.toContain(SECRET);
    expect(rawRow?.api_key_env_var).toBe("GROQ_API_KEY");

    await updateCustomProvider({
      actorUserId: "admin-1",
      providerKey: "crudgroq",
      patch: { displayName: "Groq CRUD Updated", notes: "updated note" },
      reason: "rename provider",
    });
    expect((await getCustomProviderAdmin("crudgroq")).provider.displayName).toBe("Groq CRUD Updated");

    const updatedPolicies = await updateCustomProviderPlanPolicies({
      actorUserId: "admin-1",
      providerKey: "crudgroq",
      reason: "limit free plan and specific models",
      policies: [
        { planKey: "free", isAllowed: true, maxRequestsPerMonth: 50, maxTokensPerRequest: 2000, allowedModelIds: ["llama-3.3-70b-versatile"] },
        { planKey: "business", isAllowed: true, maxRequestsPerMonth: null, maxTokensPerRequest: null, allowedModelIds: [] },
      ],
    });
    const freePolicy = updatedPolicies.planPolicies.find((policy) => policy.plan_key === "free");
    expect(freePolicy?.is_allowed).toBe(true);
    expect(freePolicy?.max_requests_per_month).toBe(50);
    expect(freePolicy?.max_tokens_per_request).toBe(2000);
    expect(await checkCustomProviderPlanPolicy({ providerKey: "crudgroq", plan: "free", modelId: "mixtral-8x7b-32768" })).toMatchObject({ allowed: false, reason: "MODEL_NOT_ALLOWED" });
    expect(await checkCustomProviderPlanPolicy({ providerKey: "crudgroq", plan: "free", modelId: "llama-3.3-70b-versatile", maxTokens: 5000 })).toMatchObject({ allowed: false, reason: "TOKEN_LIMIT_EXCEEDED" });

    const events = await adminEventsFor("crudgroq");
    expect(events.map((event) => event.action)).toEqual(expect.arrayContaining(["created", "updated", "plan_policy_changed"]));
    const audits = await auditFor("crudgroq");
    expect(audits.map((audit) => audit.action)).toEqual(expect.arrayContaining(["admin.custom_provider.created", "admin.custom_provider.updated", "admin.custom_provider.plan_policy_changed"]));
    expect(JSON.stringify(audits)).not.toContain(SECRET);

    const deleted = await deleteCustomProvider({ actorUserId: "admin-1", providerKey: "crudgroq", reason: "test cleanup delete" });
    expect(deleted.deleted).toBe(true);
    expect((await adminEventsFor("crudgroq")).some((event) => event.action === "deleted")).toBe(true);
    expect((await auditFor("crudgroq")).some((audit) => audit.action === "admin.custom_provider.deleted")).toBe(true);
  });

  it("rejects invalid or SSRF base URLs and refuses enabling a provider whose env var is unset", async () => {
    await expect(createCustomProvider({
      actorUserId: "admin-1",
      providerKey: "ssrfplain",
      displayName: "SSRF",
      baseUrl: "http://api.example.com/v1",
      apiKeyEnvVar: "GROQ_API_KEY",
    })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(createCustomProvider({
      actorUserId: "admin-1",
      providerKey: "ssrfmeta",
      displayName: "SSRF metadata",
      baseUrl: "http://169.254.169.254/latest/meta-data",
      apiKeyEnvVar: "GROQ_API_KEY",
    })).rejects.toMatchObject({ code: "EGRESS_DENIED" });

    await expect(createCustomProvider({
      actorUserId: "admin-1",
      providerKey: "missingkey",
      displayName: "Missing key",
      baseUrl: "https://api.example.com/v1",
      apiKeyEnvVar: "CEREBRAS_API_KEY",
      isEnabled: true,
    })).rejects.toMatchObject({ code: "PROVIDER_NOT_CONFIGURED" });

    // Arbitrary process env names are rejected by the provider-key allowlist.
    await expect(createCustomProvider({
      actorUserId: "admin-1",
      providerKey: "arbitraryenv",
      displayName: "Arbitrary env",
      baseUrl: "https://api.example.com/v1",
      apiKeyEnvVar: "SUPABASE_SERVICE_ROLE_KEY",
    })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await createCustomProvider({
      actorUserId: "admin-1",
      providerKey: "disabledfirst",
      displayName: "Disabled first",
      baseUrl: "https://api.example.com/v1",
      apiKeyEnvVar: "XAI_API_KEY",
    });
    const before = await adminEventsFor("disabledfirst");
    await expect(updateCustomProvider({
      actorUserId: "admin-1",
      providerKey: "disabledfirst",
      patch: { isEnabled: true },
    })).rejects.toMatchObject({ code: "PROVIDER_NOT_CONFIGURED" });
    expect(await adminEventsFor("disabledfirst")).toHaveLength(before.length);
    await deleteCustomProvider({ actorUserId: "admin-1", providerKey: "disabledfirst" });

    expect(() => validateProviderBaseUrl("https://metadata.google.internal/computeMetadata/v1")).toThrow(ProviderError);
  });

  it("never returns env secret values and projects only presence", () => {
    const projection = projectCustomProvider({
      id: "row-1",
      provider_key: "groq",
      display_name: "Groq",
      provider_type: "openai_compatible",
      base_url: "https://api.groq.com/openai/v1",
      api_key_env_var: "GROQ_API_KEY",
      models_available: ["model-a"],
      is_enabled: true,
      health_status: "healthy",
    });
    expect(projection.envConfigured).toBe(true);
    expect(projection.envPresence).toEqual({ name: "GROQ_API_KEY", configured: true });
    expect(JSON.stringify(projection)).not.toContain(SECRET);
    const absent = projectCustomProvider({
      provider_key: "together",
      display_name: "Together",
      provider_type: "openai_compatible",
      base_url: "https://api.together.xyz/v1",
      api_key_env_var: "TOGETHER_API_KEY",
    });
    expect(absent.envConfigured).toBe(false);
    expect(absent.envStatus).toBe("not_configured");
  });
});

describe("custom provider connection test, model fetch and health", () => {
  it("tests connection, records health + admin + audit events, and fetches /models", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    const state: MockProviderState = { calls: [] };
    const deps = { fetchImpl: createMockProviderFetch(state), envLookup: () => SECRET };
    await createCustomProvider({
      actorUserId: "admin-1",
      providerKey: "healthgroq",
      displayName: "Health Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKeyEnvVar: "GROQ_API_KEY",
      defaultModelId: "llama-3.3-70b-versatile",
      deps,
    });

    const tested = await testCustomProviderConnection({ actorUserId: "admin-1", providerKey: "healthgroq", deps });
    expect(tested.result.ok).toBe(true);
    expect(tested.healthEventId).toBeTruthy();
    const detail = await getCustomProviderAdmin("healthgroq", deps);
    expect(detail.provider.healthStatus).toBe("healthy");
    expect(detail.provider.lastHealthCheckAt).toBeTruthy();
    expect(detail.recentHealthEvents[0]?.event_type).toBe("test_connection");

    const listed = await fetchCustomProviderModels({ actorUserId: "admin-1", providerKey: "healthgroq", deps });
    expect(listed.models).toEqual([...LISTED_MODELS].sort((a, b) => a.localeCompare(b)));
    const events = await getStore().list<Record<string, unknown>>("custom_provider_health_events", { provider_key: "healthgroq" });
    expect(events.map((event) => event.event_type)).toEqual(expect.arrayContaining(["test_connection", "model_list"]));
    expect((await adminEventsFor("healthgroq")).some((event) => event.action === "test_connection_run")).toBe(true);
    expect((await auditFor("healthgroq")).some((audit) => audit.action === "admin.custom_provider.test_connection_run")).toBe(true);

    // Failure path redacts the secret from stored error messages and marks the provider down.
    const failState: MockProviderState = { calls: [], failAll: true };
    const failing = await runCustomProviderHealthCheck({
      providerKey: "healthgroq",
      actorUserId: "admin-1",
      deps: { fetchImpl: createMockProviderFetch(failState), envLookup: () => SECRET, sleep: async () => undefined },
    });
    expect(failing.status).toBe("down");
    const failedDetail = await getCustomProviderAdmin("healthgroq", deps);
    expect(failedDetail.provider.healthStatus).toBe("down");
    expect(JSON.stringify(failedDetail.recentHealthEvents)).not.toContain(SECRET);
    expect((await auditFor("healthgroq")).some((audit) => audit.action === "admin.custom_provider.health_check_run")).toBe(true);

    // Sweep includes only enabled providers and updates status.
    setEnv({ GROQ_API_KEY: SECRET });
    await updateCustomProvider({ actorUserId: "admin-1", providerKey: "healthgroq", patch: { isEnabled: true }, deps });
    const sweep = await healthSweepCustomProviders({ fetchImpl: createMockProviderFetch({ calls: [] }), envLookup: () => SECRET, sleep: async () => undefined });
    expect(sweep.checked).toBeGreaterThanOrEqual(1);
    expect(sweep.healthy).toBeGreaterThanOrEqual(1);
    const dashboard = await getCustomProviderHealthDashboard();
    expect(Array.isArray(dashboard.providers)).toBe(true);
    await deleteCustomProvider({ actorUserId: "admin-1", providerKey: "healthgroq" });
  });

  it("enabling a provider triggers a best-effort health check", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    const state: MockProviderState = { calls: [] };
    const deps = { fetchImpl: createMockProviderFetch(state), envLookup: () => SECRET };
    await createCustomProvider({
      actorUserId: "admin-1",
      providerKey: "enablegroq",
      displayName: "Enable Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKeyEnvVar: "GROQ_API_KEY",
      modelsAvailable: ["llama-3.3-70b-versatile"],
      deps,
    });
    const enabled = await updateCustomProvider({ actorUserId: "admin-1", providerKey: "enablegroq", patch: { isEnabled: true }, reason: "enable provider", deps });
    expect(enabled.isEnabled).toBe(true);
    expect(enabled.healthStatus).toBe("healthy");
    expect(state.calls.some((call) => call.url.endsWith("/models"))).toBe(true);
    const actions = (await adminEventsFor("enablegroq")).map((event) => event.action);
    expect(actions).toEqual(expect.arrayContaining(["created", "enabled", "health_check_run"]));
    await deleteCustomProvider({ actorUserId: "admin-1", providerKey: "enablegroq" });
  });
});

describe("resolver plan gating and Studio model listing", () => {
  it("allows Pro/Plus/Enterprise and blocks Free with structured FEATURE_RESTRICTED", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    await createCustomProvider({
      actorUserId: "admin-test",
      providerKey: "gategroq",
      displayName: "Gate Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKeyEnvVar: "GROQ_API_KEY",
      defaultModelId: "llama-3.3-70b-versatile",
      modelsAvailable: LISTED_MODELS,
    });
    await updateCustomProvider({
      actorUserId: "admin-test",
      providerKey: "gategroq",
      patch: { isEnabled: true },
      deps: { fetchImpl: createMockProviderFetch({ calls: [] }), envLookup: () => SECRET },
    });

    const proOrg = await createOrg("pro");
    const freeOrg = await createOrg("free");
    const plusOrg = await createOrg("free");
    await setEffectivePlan(plusOrg, "plus");
    const businessOrg = await createOrg("free");
    await setEffectivePlan(businessOrg, "business");

    const resolved = await resolveModelEndpoint("custom:gategroq/llama-3.3-70b-versatile", proOrg, { envLookup: () => SECRET, fetchImpl: createMockProviderFetch({ calls: [] }) });
    expect(resolved?.providerKey).toBe("gategroq");
    expect(resolved?.modelId).toBe("llama-3.3-70b-versatile");
    expect(resolved?.adapter.providerKey).toBe("gategroq");

    for (const orgId of [plusOrg, businessOrg]) {
      const resolvedPlus = await resolveModelEndpoint("gategroq/llama-3.3-70b-versatile", orgId, { envLookup: () => SECRET, fetchImpl: createMockProviderFetch({ calls: [] }) });
      expect(resolvedPlus?.providerKey).toBe("gategroq");
    }

    let freeError: unknown;
    try {
      await resolveModelEndpoint("custom:gategroq/llama-3.3-70b-versatile", freeOrg, { envLookup: () => SECRET });
    } catch (error) {
      freeError = error;
    }
    expect(freeError).toBeInstanceOf(AppError);
    expect((freeError as AppError).code).toBe("FEATURE_RESTRICTED");
    expect((freeError as AppError).status).toBe(403);
    const details = (freeError as AppError).details as Record<string, unknown>;
    expect(details.feature).toBe("studio.model.custom_provider");
    expect(details.currentPlan).toBe("free");
    expect(Array.isArray(details.requiredPlans)).toBe(true);
    expect(String(details.upgradeUrl)).toContain("/pricing");

    // Non-custom ids and disabled/down providers fall through to the Phase 6 gateway (null).
    expect(await resolveModelEndpoint("studio-local-v1", proOrg)).toBeNull();
    expect(parseCustomSelection("custom:gategroq/llama-3.3-70b-versatile")).toEqual({ providerKey: "gategroq", modelId: "llama-3.3-70b-versatile", compositeId: "gategroq/llama-3.3-70b-versatile" });
    expect(parseCustomSelection("33333333-3333-4333-8333-333333333301")).toBeNull();

    // Studio custom models: allowed for Pro, empty for Free.
    const proModels = await listCustomStudioModels({ orgId: proOrg, plan: "pro" });
    expect(proModels.some((model) => model.id === "gategroq/llama-3.3-70b-versatile" && model.provider === "gategroq")).toBe(true);
    const freeModels = await listCustomStudioModels({ orgId: freeOrg, plan: "free" });
    expect(freeModels).toHaveLength(0);

    // Down provider is hidden from Studio and resolver returns null for fallback.
    await getStore().updateRows("custom_model_providers", { provider_key: "gategroq" }, { health_status: "down" });
    expect(await resolveModelEndpoint("custom:gategroq/llama-3.3-70b-versatile", proOrg, { envLookup: () => SECRET })).toBeNull();
    expect((await listCustomStudioModels({ orgId: proOrg, plan: "pro" })).some((model) => model.provider === "gategroq")).toBe(false);
    await getStore().updateRows("custom_model_providers", { provider_key: "gategroq" }, { health_status: "healthy" });

    // Plan-specific allowed model list triggers MODEL_NOT_ALLOWED.
    await updateCustomProviderPlanPolicies({
      actorUserId: "admin-test",
      providerKey: "gategroq",
      reason: "restrict pro models",
      policies: [{ planKey: "pro", isAllowed: true, maxRequestsPerMonth: null, maxTokensPerRequest: null, allowedModelIds: ["mixtral-8x7b-32768"] }],
    });
    await expect(resolveModelEndpoint("custom:gategroq/llama-3.3-70b-versatile", proOrg, { envLookup: () => SECRET })).rejects.toMatchObject({
      code: "FEATURE_RESTRICTED",
      details: expect.objectContaining({ reason: "MODEL_NOT_ALLOWED" }),
    });
    await deleteCustomProvider({ actorUserId: "admin-test", providerKey: "gategroq" });
  });
});

describe("runtime custom provider usage, rate limiting and tenant isolation", () => {
  it("records usage per org and isolates cross-tenant usage", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    await createEnabledGroqProvider("usagegroq");
    const orgA = await createOrg("pro");
    const orgB = await createOrg("pro");
    const state: MockProviderState = { calls: [] };
    const resolved = await resolveModelEndpoint("custom:usagegroq/llama-3.3-70b-versatile", orgA, {
      envLookup: () => SECRET,
      fetchImpl: createMockProviderFetch(state),
    });
    expect(resolved).toBeTruthy();
    const result = await callCustomProviderWithUsage({
      orgId: orgA,
      resolved: resolved!,
      messages: [{ role: "user", content: "hello" }],
      requestId: "req-usage-1",
    });
    expect(result.tokenInput).toBe(21);
    expect(result.tokenOutput).toBe(13);
    const usageA = await getStore().list<Record<string, unknown>>("custom_provider_usage_events", { org_id: orgA, provider_key: "usagegroq" });
    expect(usageA).toHaveLength(1);
    expect(usageA[0]).toMatchObject({ status: "success", token_input: 21, token_output: 13, request_id: "req-usage-1", model_id: "llama-3.3-70b-versatile" });
    const usageB = await getStore().list<Record<string, unknown>>("custom_provider_usage_events", { org_id: orgB, provider_key: "usagegroq" });
    expect(usageB).toHaveLength(0);

    // Timeout/error usage is recorded with the right status.
    const failing = await resolveModelEndpoint("custom:usagegroq/llama-3.3-70b-versatile", orgA, {
      envLookup: () => SECRET,
      fetchImpl: createMockProviderFetch({ calls: [], failChat: true }),
    });
    await expect(callCustomProviderWithUsage({
      orgId: orgA,
      resolved: failing!,
      messages: [{ role: "user", content: "fail" }],
      requestId: "req-usage-fail",
    })).rejects.toBeInstanceOf(ProviderError);
    const usageAfterFail = await getStore().list<Record<string, unknown>>("custom_provider_usage_events", { org_id: orgA, provider_key: "usagegroq" }, { orderBy: "created_at", ascending: false });
    expect(usageAfterFail[0]?.status).toBe("error");

    // Phase 6 fallback helper returns the seeded getlayers model.
    const fallback = await resolvePhase6FallbackModel({ orgId: orgA, plan: "pro" });
    expect(fallback?.provider).toBe("getlayers");
    await deleteCustomProvider({ actorUserId: "admin-test", providerKey: "usagegroq" });
  });

  it("supports streaming chat completion through the adapter contract", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    const state: MockProviderState = { calls: [] };
    const result = await callProviderChatCompletion(
      {
        provider_key: "streambook",
        display_name: "Stream Book",
        provider_type: "openai_compatible",
        base_url: "https://api.groq.com/openai/v1",
        api_key_env_var: "GROQ_API_KEY",
      },
      { model: "m", messages: [{ role: "user", content: "go" }], stream: true },
      { fetchImpl: createMockProviderFetch(state), envLookup: () => SECRET },
    );
    expect(result.finishReason).toBe("stop");
    expect(result.tokenInput).toBeGreaterThan(0);
  });
});

describe("runtime integration and fallback to Phase 6", () => {
  it("runs the agent custom branch and returns summary/tool calls", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    await createEnabledGroqProvider("agentgroq");
    const orgId = await createOrg("pro");
    vi.stubGlobal("fetch", createMockProviderFetch({ calls: [] }));
    try {
      const result = await runCustomProviderAgentModel({
        orgId,
        modelId: "custom:agentgroq/llama-3.3-70b-versatile",
        prompt: "Create a component",
        contextText: "project files",
        maxTokens: 1000,
      });
      expect(result).not.toBeNull();
      expect(result?.provider).toBe("agentgroq");
      expect(result?.summary).toBe("Created a component.");
      expect(result?.toolCalls[0]?.tool).toBe("files.create");
      const usage = await getStore().list<Record<string, unknown>>("custom_provider_usage_events", { org_id: orgId, provider_key: "agentgroq" });
      expect(usage[0]).toMatchObject({ status: "success", token_input: 21, token_output: 13 });

      // Agent runtime conditional branch: an agent_model_routes row pointing at the composite custom id.
      const store = getStore();
      const seededRoute = await store.getOne<Record<string, unknown>>("agent_model_routes", { task_type: "visual_only" });
      expect(seededRoute).toBeTruthy();
      const localModel = (await store.listModelConfigs(true)).find((model) => model.provider === "getlayers");
      expect(localModel).toBeTruthy();
      await store.updateRows("agent_model_routes", { task_type: "visual_only" }, {
        provider: "agentgroq",
        model_config_id: localModel!.id,
        model_id: "custom:agentgroq/llama-3.3-70b-versatile",
        required_capabilities: ["coding"],
        fallback_provider: null,
        fallback_model_id: null,
        fallback_model_config_id: null,
        enabled: true,
      });
      try {
        const routed = await invokeAgentModel({
          orgId,
          taskType: "visual_only",
          prompt: "Create a component",
          contextText: "project files",
          contextFiles: [{ path: "src/App.tsx", content: "export default function App() { return null; }" }],
          contextBytes: 64,
        });
        expect(routed.provider).toBe("custom:agentgroq");
        expect(routed.summary).toBe("Created a component.");
        expect(routed.toolCalls[0]?.tool).toBe("files.create");
        expect(routed.modelConfigId).toBe(localModel!.id);
      } finally {
        await store.updateRows("agent_model_routes", { task_type: "visual_only" }, {
          provider: seededRoute!.provider,
          model_config_id: seededRoute!.model_config_id,
          model_id: seededRoute!.model_id,
          required_capabilities: seededRoute!.required_capabilities,
          fallback_provider: seededRoute!.fallback_provider ?? null,
          fallback_model_id: seededRoute!.fallback_model_id ?? null,
          fallback_model_config_id: seededRoute!.fallback_model_config_id ?? null,
          enabled: true,
        });
      }
    } finally {
      vi.unstubAllGlobals();
    }
    await deleteCustomProvider({ actorUserId: "admin-test", providerKey: "agentgroq" });
  });

  it("falls back to the Phase 6 model without user error when a custom provider chat call fails", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    const state: MockProviderState = { calls: [], failChat: false };
    const deps = { fetchImpl: createMockProviderFetch(state), envLookup: () => SECRET };
    await createCustomProvider({
      actorUserId: "admin-test",
      providerKey: "fallbackgroq",
      displayName: "Fallback Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKeyEnvVar: "GROQ_API_KEY",
      defaultModelId: "llama-3.3-70b-versatile",
      modelsAvailable: ["llama-3.3-70b-versatile"],
      deps,
    });
    await updateCustomProvider({ actorUserId: "admin-test", providerKey: "fallbackgroq", patch: { isEnabled: true }, deps });
    const orgId = await createOrg("pro");
    const auth = authFor(orgId, "pro");
    const projectId = await createProject(orgId, auth.userId);

    // Crash the custom chat endpoint after resolution; global fetch is used by runAiEdit's runtime deps.
    state.failChat = true;
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://api.groq.com/openai/v1")) {
        return jsonResponse({ error: "provider down" }, 502);
      }
      return originalFetch(input, init);
    });
    try {
      const result = await runAiEdit({ auth, projectId, prompt: "Change the hero heading to Welcome", modelConfigId: "custom:fallbackgroq/llama-3.3-70b-versatile" });
      expect(result.model.provider).toBe("getlayers");
      expect(result.model.model_id).toBe("studio-local-v1");
      expect(result.assistantMessage.content).toBeTruthy();
      const audit = await getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId, action: "custom_provider.fallback" });
      expect(audit.length).toBeGreaterThanOrEqual(1);
      expect(audit[0]).toMatchObject({ resource_type: "project", resource_id: projectId });
      // Custom usage failure is recorded for the org.
      const usage = await getStore().list<Record<string, unknown>>("custom_provider_usage_events", { org_id: orgId, provider_key: "fallbackgroq" });
      expect(usage.some((row) => row.status === "error")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
    await deleteCustomProvider({ actorUserId: "admin-test", providerKey: "fallbackgroq" });
  });

  it("blocks Free plan custom model selection in runAiEdit with FEATURE_RESTRICTED", async () => {
    setEnv({ GROQ_API_KEY: SECRET });
    await createEnabledGroqProvider("freeblockgroq");
    const orgId = await createOrg("free");
    const auth = authFor(orgId, "free");
    const projectId = await createProject(orgId, auth.userId);
    await expect(runAiEdit({ auth, projectId, prompt: "Change heading", modelConfigId: "custom:freeblockgroq/llama-3.3-70b-versatile" })).rejects.toMatchObject({
      code: "FEATURE_RESTRICTED",
    });
    await deleteCustomProvider({ actorUserId: "admin-test", providerKey: "freeblockgroq" });
  });
});
