import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });

const mockState = vi.hoisted(() => ({
  auth: {
    userId: "admin-route-test",
    orgId: "org-route-test",
    role: "owner" as const,
    plan: "pro" as const,
    email: "admin@example.test",
    displayName: "Route Admin",
    isPlatformAdmin: true,
    isElevatedAdmin: false,
    securityPermissions: [] as string[],
    isDemo: false,
  },
}));

vi.mock("@/lib/auth", () => ({
  requirePlatformAdmin: async () => mockState.auth,
  requireAdminTotpSession: async () => ({ id: "test-totp-session", enrollmentId: "test-enrollment", email: mockState.auth.email }),
  requireAuthContext: async () => mockState.auth,
  getAuthContext: async () => mockState.auth,
  requireElevatedAdmin: async () => {
    if (!mockState.auth.isElevatedAdmin) {
      const { AppError } = await import("@getlayers/shared");
      throw new AppError("FORBIDDEN", "Elevated platform admin permission is required for this action.", 403, { code: "ELEVATED_ADMIN_REQUIRED" });
    }
    return mockState.auth;
  },
}));

import { getStore } from "@getlayers/db";
import { ensureProductionUpgradeSeed } from "@/features/production-upgrade/bootstrap";
import { POST as changeSubdomainRoute } from "@/app/api/admin/domains/subdomains/[id]/change/route";
import { POST as updateTargetsRoute } from "@/app/api/admin/deployment/targets/route";
import { GET as listSandboxProvidersRoute } from "@/app/api/admin/deployment/sandbox-providers/route";
import { GET as orgSubdomainRoute } from "@/app/api/orgs/[orgId]/subdomain/route";

let tempDir = "";
let baseDataFile: string | undefined;

beforeAll(async () => {
  baseDataFile = process.env.LOCAL_DATA_FILE;
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-upgrade-routes-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.E2B_API_KEY = "route-test-secret-e2b-key";
  process.env.E2B_TEAM_ID = "route-team";
  await ensureProductionUpgradeSeed();
});

beforeEach(() => {
  mockState.auth = {
    userId: "admin-route-test",
    orgId: "org-route-test",
    role: "owner",
    plan: "pro",
    email: "admin@example.test",
    displayName: "Route Admin",
    isPlatformAdmin: true,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
});

afterEach(() => {
  vi.clearAllMocks();
});

afterAll(() => {
  delete process.env.E2B_API_KEY;
  delete process.env.E2B_TEAM_ID;
  if (baseDataFile === undefined) delete process.env.LOCAL_DATA_FILE;
  else process.env.LOCAL_DATA_FILE = baseDataFile;
  delete process.env.ALLOW_DEMO_MODE;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

function ctx<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

describe("Phase 43+ admin route authorization and secret redaction", () => {
  it("returns 403 when an admin lacks domains.subdomain.manage", async () => {
    const response = await changeSubdomainRoute(
      new Request("http://localhost/api/admin/domains/subdomains/sub-1/change", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ newSubdomain: "new-name", reason: "attempt without permission" }),
      }),
      ctx({ id: "sub-1" }),
    );
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error?: { code?: string; details?: { code?: string } } };
    expect(body.error?.code).toBe("FORBIDDEN");
    expect(body.error?.details?.code).toBe("SECURITY_PERMISSION_REQUIRED");
  });

  it("requires elevated permission for target manage mutations even when the permission is present", async () => {
    mockState.auth.securityPermissions = ["deployment.target.manage"];
    const response = await updateTargetsRoute(
      new Request("http://localhost/api/admin/deployment/targets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ configKey: "remote_vm", isEnabled: false, reason: "non-elevated target change" }),
      }),
    );
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error?: { details?: { code?: string } } };
    expect(body.error?.details?.code).toBe("ELEVATED_ADMIN_REQUIRED");
  });

  it("never returns env secret values from the sandbox providers admin endpoint", async () => {
    const response = await listSandboxProvidersRoute();
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("route-test-secret-e2b-key");
    expect(text).not.toContain("route-team");
    expect(text).toContain("E2B_API_KEY");
    expect(text).toContain("configured");
    expect(text).not.toContain("MODAL_TOKEN_SECRET\":\"");
  });

  it("rejects cross-tenant org subdomain reads with 403/404", async () => {
    mockState.auth.isPlatformAdmin = false;
    mockState.auth.orgId = "org-tenant-a";
    const response = await orgSubdomainRoute(new Request("http://localhost/api/orgs/org-tenant-b/subdomain"), ctx({ orgId: "org-tenant-b" }));
    expect([403, 404]).toContain(response.status);
    const row = await getStore().getOne<Record<string, unknown>>("organizations", { id: "org-tenant-b" });
    expect(row).toBeNull();
  });
});
