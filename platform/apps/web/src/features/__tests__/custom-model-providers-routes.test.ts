import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });

const mockState = vi.hoisted(() => {
  process.env.CRON_SECRET = "cp-route-test-cron-secret";
  return {
  auth: {
    userId: "cp-route-admin",
    orgId: "org-cp-route",
    role: "owner" as const,
    plan: "pro" as const,
    email: "admin@example.test",
    displayName: "Route Admin",
    isPlatformAdmin: true,
    isElevatedAdmin: false,
    securityPermissions: ["model.provider.manage"] as string[],
    isDemo: false,
  },
  };
});

vi.mock("@/lib/auth", () => ({
  requirePlatformAdmin: async () => {
    const { AppError } = await import("@getlayers/shared");
    if (!mockState.auth.isPlatformAdmin) throw new AppError("FORBIDDEN", "Platform admin required.", 403, { code: "PLATFORM_ADMIN_REQUIRED" });
    return mockState.auth;
  },
  requireAuthContext: async () => mockState.auth,
  getAuthContext: async () => mockState.auth,
  requireAdminTotpSession: async () => ({ id: "test-totp-session", enrollmentId: "test-enrollment", email: mockState.auth.email }),
}));

import { getStore } from "@getlayers/db";
import { ensureCustomProviderSeeds } from "@/features/custom-providers/bootstrap";
import { GET as listProvidersRoute, POST as createProviderRoute } from "@/app/api/admin/models/providers/route";
import { DELETE as deleteProviderRoute, GET as getProviderRoute, PATCH as patchProviderRoute } from "@/app/api/admin/models/providers/[providerKey]/route";
import { POST as testConnectionRoute } from "@/app/api/admin/models/providers/[providerKey]/test-connection/route";
import { GET as listModelsRoute, POST as fetchModelsRoute } from "@/app/api/admin/models/providers/[providerKey]/models/route";
import { GET as listPoliciesRoute, POST as updatePoliciesRoute } from "@/app/api/admin/models/providers/plan-policies/route";
import { GET as healthRoute } from "@/app/api/admin/models/providers/health/route";
import { POST as cronHealthRoute } from "@/app/api/cron/custom-provider-health/route";

const SECRET = "gsk_route_secret_value_should_never_leak";

let tempDir = "";
let baseDataFile: string | undefined;

function ctx<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeAll(async () => {
  baseDataFile = process.env.LOCAL_DATA_FILE;
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-cp-routes-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.GROQ_API_KEY = SECRET;
  process.env.XAI_API_KEY = "xai-route-test-secret-1234";
  await ensureCustomProviderSeeds();
});

beforeEach(() => {
  mockState.auth = {
    userId: "cp-route-admin",
    orgId: "org-cp-route",
    role: "owner",
    plan: "pro",
    email: "admin@example.test",
    displayName: "Route Admin",
    isPlatformAdmin: true,
    isElevatedAdmin: false,
    securityPermissions: ["model.provider.manage"],
    isDemo: false,
  };
  process.env.GROQ_API_KEY = SECRET;
  process.env.XAI_API_KEY = "xai-route-test-secret-1234";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  delete process.env.GROQ_API_KEY;
  delete process.env.XAI_API_KEY;
  if (baseDataFile === undefined) delete process.env.LOCAL_DATA_FILE;
  else process.env.LOCAL_DATA_FILE = baseDataFile;
  delete process.env.ALLOW_DEMO_MODE;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("custom provider admin route authorization", () => {
  it("returns 403 for non-platform-admin and for admins lacking model.provider.manage", async () => {
    mockState.auth.isPlatformAdmin = false;
    let response = await listProvidersRoute();
    expect(response.status).toBe(403);

    mockState.auth.isPlatformAdmin = true;
    mockState.auth.securityPermissions = ["deployment.server.manage"];
    response = await listProvidersRoute();
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error?: { code?: string; details?: { code?: string } } };
    expect(body.error?.details?.code).toBe("SECURITY_PERMISSION_REQUIRED");

    response = await createProviderRoute(
      new Request("http://localhost/api/admin/models/providers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          providerKey: "unauth",
          displayName: "Unauthorized",
          baseUrl: "https://api.groq.com/openai/v1",
          apiKeyEnvVar: "GROQ_API_KEY",
        }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it("runs the health cron sweep in demo mode for enabled providers", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ data: [] }));
    const response = await cronHealthRoute(new Request("http://localhost/api/cron/custom-provider-health", { method: "POST", headers: { "x-cron-secret": "cp-route-test-cron-secret" } }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data?: { job?: string; checked?: number } };
    expect(body.data?.job).toBe("custom-provider-health");
    expect(typeof body.data?.checked).toBe("number");
  });
});

describe("custom provider admin API lifecycle", () => {
  it("creates a provider without returning secrets, then tests connection, fetches models, updates policies and deletes", async () => {
    const createResponse = await createProviderRoute(
      new Request("http://localhost/api/admin/models/providers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          providerKey: "routegroq",
          displayName: "Route Groq",
          baseUrl: "https://api.groq.com/openai/v1",
          apiKeyEnvVar: "GROQ_API_KEY",
          defaultModelId: "llama-3.3-70b-versatile",
          modelsAvailable: ["llama-3.3-70b-versatile"],
          reason: "route test create",
        }),
      }),
    );
    expect(createResponse.status).toBe(201);
    const createdText = await createResponse.text();
    expect(createdText).not.toContain(SECRET);
    const created = JSON.parse(createdText) as { data?: { provider: Record<string, unknown> } };
    expect(created.data?.provider.providerKey).toBe("routegroq");
    expect(created.data?.provider.envConfigured).toBe(true);

    const listResponse = await listProvidersRoute();
    expect(listResponse.status).toBe(200);
    const listText = await listResponse.text();
    expect(listText).not.toContain(SECRET);
    expect(listText).toContain("GROQ_API_KEY");

    const detailResponse = await getProviderRoute(new Request("http://localhost/api/admin/models/providers/routegroq"), ctx({ providerKey: "routegroq" }));
    expect(detailResponse.status).toBe(200);
    expect(await detailResponse.text()).not.toContain(SECRET);

    // Rejects bad base URL with 400/403 and no audit side effect.
    const badResponse = await patchProviderRoute(
      new Request("http://localhost/api/admin/models/providers/routegroq", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseUrl: "http://169.254.169.254/latest/meta-data", reason: "ssrf attempt" }),
      }),
      ctx({ providerKey: "routegroq" }),
    );
    expect(badResponse.status).toBe(403);

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/models")) return jsonResponse({ data: [{ id: "llama-3.3-70b-versatile" }, { id: "mixtral-8x7b-32768" }] });
      return jsonResponse({ error: "not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const testResponse = await testConnectionRouteSafely();
    expect(testResponse.status).toBe(200);
    const testBody = (await testResponse.json()) as { data?: { result?: { ok?: boolean } } };
    expect(testBody.data?.result?.ok).toBe(true);
    expect(JSON.stringify(testBody)).not.toContain(SECRET);

    const modelsResponse = await fetchModelsRoute(new Request("http://localhost/api/admin/models/providers/routegroq/models", { method: "POST" }), ctx({ providerKey: "routegroq" }));
    expect(modelsResponse.status).toBe(200);
    const modelsBody = (await modelsResponse.json()) as { data?: { models: string[] } };
    expect(modelsBody.data?.models).toEqual(["llama-3.3-70b-versatile", "mixtral-8x7b-32768"]);
    expect(fetchMock).toHaveBeenCalled();

    const getModelsResponse = await listModelsRoute(new Request("http://localhost/api/admin/models/providers/routegroq/models"), ctx({ providerKey: "routegroq" }));
    expect(getModelsResponse.status).toBe(200);

    const invalidPolicyResponse = await updatePoliciesRoute(
      new Request("http://localhost/api/admin/models/providers/plan-policies", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providerKey: "routegroq", reason: "", policies: [{ planKey: "pro", isAllowed: true }] }),
      }),
    );
    expect(invalidPolicyResponse.status).toBe(400);

    const policyResponse = await updatePoliciesRoute(
      new Request("http://localhost/api/admin/models/providers/plan-policies", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          providerKey: "routegroq",
          reason: "Route test free gating",
          policies: [
            { planKey: "free", isAllowed: false },
            { planKey: "pro", isAllowed: true, maxTokensPerRequest: 4000, allowedModelIds: ["llama-3.3-70b-versatile"] },
          ],
        }),
      }),
    );
    expect(policyResponse.status).toBe(200);

    const policiesListResponse = await listPoliciesRoute();
    expect(policiesListResponse.status).toBe(200);
    expect(await policiesListResponse.text()).not.toContain(SECRET);

    const healthResponse = await healthRoute();
    expect(healthResponse.status).toBe(200);
    expect(await healthResponse.text()).not.toContain(SECRET);

    const events = await getStore().list<Record<string, unknown>>("custom_provider_admin_events", { provider_key: "routegroq" });
    expect(events.map((event) => event.action)).toEqual(expect.arrayContaining(["created", "test_connection_run", "plan_policy_changed"]));
    const audits = await getStore().list<Record<string, unknown>>("audit_logs", { resource_type: "custom_model_provider", resource_id: "routegroq" });
    expect(audits.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(audits)).not.toContain(SECRET);

    const deleteResponse = await deleteProviderRoute(
      new Request("http://localhost/api/admin/models/providers/routegroq", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "route test cleanup" }),
      }),
      ctx({ providerKey: "routegroq" }),
    );
    expect(deleteResponse.status).toBe(200);
  });
});

async function testConnectionRouteSafely(): Promise<Response> {
  return testConnectionRoute(
    new Request("http://localhost/api/admin/models/providers/routegroq/test-connection", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
    ctx({ providerKey: "routegroq" }),
  );
}
