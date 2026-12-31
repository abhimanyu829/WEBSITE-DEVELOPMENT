import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  userId: null as string | null,
  email: null as string | null,
  name: "Clerk User",
  claimPlatformAdmin: false,
  orgId: null as string | null,
  orgRole: null as string | null,
}));

vi.mock("@clerk/nextjs/server", () => {
  const authFn = async () => ({
    userId: mockState.userId,
    sessionClaims: {
      email: mockState.email,
      name: mockState.name,
      platform_admin: mockState.claimPlatformAdmin,
    },
    orgId: mockState.orgId,
    orgRole: mockState.orgRole,
  });
  return {
    auth: authFn,
    currentUser: async () =>
      mockState.email
        ? { primaryEmailAddressId: "email_primary", emailAddresses: [{ id: "email_primary", emailAddress: mockState.email }] }
        : null,
    clerkClient: async () => ({
      users: {
        getUser: async () =>
          mockState.userId
            ? {
                id: mockState.userId,
                primaryEmailAddressId: mockState.email ? "email_primary" : null,
                emailAddresses: mockState.email ? [{ id: "email_primary", emailAddress: mockState.email }] : [],
              }
            : null,
      },
    }),
    clerkMiddleware: (handler: (auth: typeof authFn, request: unknown, event: unknown) => Promise<Response>) =>
      async (request: unknown, event: unknown) => handler(authFn, request, event),
  };
});

import { getStore, resetStoreCache } from "@getlayers/db";
import { listAdminAccessAttempts } from "@getlayers/admin-access";
import { NextRequest } from "next/server";

const totpMock = vi.hoisted(() => ({ token: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "__admin_totp_session" && totpMock.token ? { name, value: totpMock.token } : undefined,
    set: () => undefined,
  }),
  headers: async () => new Headers(),
}));

async function issueTotpSession(email: string): Promise<string> {
  const { createSession } = await import("@getlayers/admin-totp");
  const result = await createSession(
    "secret-admin-test-enrollment",
    email,
    "a".repeat(64),
    "127.0.0.1",
    "secret-admin-test",
  );
  totpMock.token = result.rawToken;
  return result.rawToken;
}

let tempDir = "";
let authModule: typeof import("@/lib/auth");
let whoamiRoute: typeof import("@/app/api/auth/whoami/route");
let proxyModule: typeof import("@/proxy");
let usersRoute: typeof import("@/app/api/admin/users/route");
let cleanupModule: typeof import("@/features/admin-access/cleanup");
let robotsModule: typeof import("@/app/robots");
let sitemapModule: typeof import("@/app/sitemap");

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-secret-admin-"));
  setEnv("LOCAL_DATA_FILE", join(tempDir, "store.json"));
  setEnv("ALLOW_DEMO_MODE", "true");
  setEnv("SUPABASE_URL", undefined);
  setEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  setEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_secret_admin");
  setEnv("CLERK_SECRET_KEY", "sk_test_secret_admin");
  setEnv("ADMIN_EMAIL_ALLOWLIST", undefined);
  setEnv("ADMIN_TOTP_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  resetStoreCache();
  authModule = await import("@/lib/auth");
  whoamiRoute = await import("@/app/api/auth/whoami/route");
  proxyModule = await import("@/proxy");
  usersRoute = await import("@/app/api/admin/users/route");
  cleanupModule = await import("@/features/admin-access/cleanup");
  robotsModule = await import("@/app/robots");
  sitemapModule = await import("@/app/sitemap");
});

beforeEach(() => {
  mockState.userId = null;
  mockState.email = null;
  mockState.claimPlatformAdmin = false;
  mockState.orgId = null;
  mockState.orgRole = null;
  totpMock.token = null;
  setEnv("ADMIN_EMAIL_ALLOWLIST", undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

afterAll(() => {
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetStoreCache();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

function allowlisted(email = "luckypal5002@gmail.com"): void {
  mockState.userId = `user_${email.replace(/[^a-z0-9]/gi, "_")}`;
  mockState.email = email;
  mockState.orgId = "org_secret_admin";
  mockState.orgRole = "org:admin";
}

describe("Secret Admin server-authoritative allowlist", () => {
  it("rejects non-allowlisted users with 404 even when platform_admin claims and DB flags exist", async () => {
    allowlisted("evil@example.com");
    mockState.claimPlatformAdmin = true;
    // Simulate a DB profile that still has is_platform_admin=true from the legacy system.
    await getStore().insertRow("profiles", {
      clerk_user_id: mockState.userId,
      email: "evil@example.com",
      display_name: "Legacy Admin",
      avatar_url: null,
      is_platform_admin: true,
    });
    const context = await authModule.getAuthContext();
    expect(context.isPlatformAdmin).toBe(false);
    expect(context.isElevatedAdmin).toBe(false);
    expect(context.securityPermissions).toEqual([]);
    await expect(authModule.requirePlatformAdmin()).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    const attempts = await listAdminAccessAttempts({ email: "evil@example.com", outcome: "not_allowlisted" });
    expect(attempts.length).toBeGreaterThanOrEqual(1);
  });

  it("grants both hardcoded allowlisted emails full admin panel access and logs granted, while destructive elevation stays separate", async () => {
    for (const email of ["luckypal5002@gmail.com", "support@abhibhideveloper.tech"]) {
      allowlisted(email);
      const context = await authModule.requirePlatformAdmin();
      expect(context.email).toBe(email);
      expect(context.isPlatformAdmin).toBe(true);
      // Destructive/elevated actions require a separate elevation claim or PLATFORM_ELEVATED_ADMIN_EMAILS entry.
      expect(context.isElevatedAdmin).toBe(false);
      expect(context.securityPermissions).toContain("model.provider.manage");
      expect(context.securityPermissions).toContain("security.session.inspect");
      await expect(authModule.requireElevatedAdmin()).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    }
    const grants = await listAdminAccessAttempts({ outcome: "granted" });
    expect(grants.some((row) => row.email === "luckypal5002@gmail.com")).toBe(true);
    expect(grants.some((row) => row.email === "support@abhibhideveloper.tech")).toBe(true);
  });

  it("env ADMIN_EMAIL_ALLOWLIST adds emails but cannot remove defaults", async () => {
    setEnv("ADMIN_EMAIL_ALLOWLIST", "extra-admin@example.com");
    allowlisted("extra-admin@example.com");
    await expect(authModule.requirePlatformAdmin()).resolves.toMatchObject({ email: "extra-admin@example.com", isPlatformAdmin: true });

    allowlisted("luckypal5002@gmail.com");
    await expect(authModule.requirePlatformAdmin()).resolves.toMatchObject({ email: "luckypal5002@gmail.com", isPlatformAdmin: true });
  });
});

describe("Secret Admin admin APIs and middleware", () => {
  it("returns 404 for non-allowlisted admin API calls and 200 for allowlisted", async () => {
    allowlisted("random@user.com");
    mockState.claimPlatformAdmin = true;
    let response = await usersRoute.GET();
    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).toContain("NOT_FOUND");

    allowlisted("luckypal5002@gmail.com");
    response = await usersRoute.GET();
    expect(response.status).toBe(404);

    await issueTotpSession("luckypal5002@gmail.com");
    response = await usersRoute.GET();
    expect(response.status).toBe(200);
  });

  it("middleware rewrites /admin and /api/admin to 404 for non-allowlisted and unauthenticated users, and logs attempts", async () => {
    // unauthenticated
    mockState.userId = null;
    mockState.email = null;
    let response = await proxyModule.default(new NextRequest("http://localhost:3000/admin"), {} as never);
    let rewrite = response.headers.get("x-middleware-rewrite") ?? "";
    expect(rewrite).toContain("/404");
    expect(response.headers.get("www-authenticate")).toBeNull();
    let rows = await listAdminAccessAttempts({ outcome: "unauthenticated" });
    expect(rows.some((row) => row.path === "/admin")).toBe(true);

    // non-allowlisted authenticated
    allowlisted("intruder@example.com");
    mockState.claimPlatformAdmin = true;
    response = await proxyModule.default(new NextRequest("http://localhost:3000/api/admin/users"), {} as never);
    rewrite = response.headers.get("x-middleware-rewrite") ?? "";
    expect(rewrite).toContain("/404");
    rows = await listAdminAccessAttempts({ outcome: "middleware_denied" });
    expect(rows.some((row) => row.email === "intruder@example.com" && row.path === "/api/admin/users")).toBe(true);

    // allowlisted without a TOTP session is redirected to the verify page,
    // and admin APIs are hidden with the same 404 shape until TOTP passes.
    allowlisted("luckypal5002@gmail.com");
    response = await proxyModule.default(new NextRequest("http://localhost:3000/admin"), {} as never);
    expect(response.headers.get("location")).toContain("/admin/verify-totp");
    response = await proxyModule.default(new NextRequest("http://localhost:3000/api/admin/users"), {} as never);
    expect(response.headers.get("x-middleware-rewrite") ?? "").toContain("/404");

    // allowlisted with a valid TOTP session passes through
    const issued = await issueTotpSession("luckypal5002@gmail.com");
    response = await proxyModule.default(
      new NextRequest("http://localhost:3000/admin", { headers: { cookie: `__admin_totp_session=${issued}` } }),
      {} as never,
    );
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    expect(response.status).toBe(200);
    expect(response.headers.get("x-request-id")).toBeTruthy();
    expect(response.headers.get("www-authenticate")).toBeNull();

    // allowlisted TOTP pages remain reachable without a session (behind allowlist)
    totpMock.token = null;
    response = await proxyModule.default(new NextRequest("http://localhost:3000/admin/verify-totp"), {} as never);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();

    // public page unaffected
    response = await proxyModule.default(new NextRequest("http://localhost:3000/templates"), {} as never);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("whoami returns server-validated booleans with no-store and never leaks the email or allowlist", async () => {
    mockState.userId = null;
    mockState.email = null;
    let response = await whoamiRoute.GET();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ isPlatformAdmin: false, userId: null });

    allowlisted("random@user.com");
    mockState.claimPlatformAdmin = true;
    response = await whoamiRoute.GET();
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ isPlatformAdmin: false, userId: mockState.userId });
    expect(text).not.toContain("random@user.com");
    expect(text).not.toContain("luckypal5002@gmail.com");

    allowlisted("support@abhibhideveloper.tech");
    response = await whoamiRoute.GET();
    const allowed = (await response.json()) as { isPlatformAdmin: boolean; userId: string };
    expect(allowed).toEqual({ isPlatformAdmin: true, userId: mockState.userId });
  });
});

describe("Secret Admin audit cleanup, robots, sitemap and static defenses", () => {
  it("cleans up audit attempts older than 90 days and keeps recent ones", async () => {
    const store = getStore();
    const now = Date.UTC(2026, 5, 1);
    const oldIso = new Date(now - 91 * 24 * 60 * 60 * 1000).toISOString();
    const recentIso = new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString();
    await store.insertRow("admin_access_attempts", { user_id: "old", email: "old@example.com", ip: null, user_agent: null, path: "/admin", method: "GET", outcome: "not_allowlisted", created_at: oldIso });
    await store.insertRow("admin_access_attempts", { user_id: "recent", email: "recent@example.com", ip: null, user_agent: null, path: "/admin", method: "GET", outcome: "not_allowlisted", created_at: recentIso });
    const result = await cleanupModule.cleanupAdminAccessAttempts({ now, store });
    expect(result.deleted).toBeGreaterThanOrEqual(1);
    expect(await store.getOne("admin_access_attempts", { user_id: "old" })).toBeNull();
    expect(await store.getOne("admin_access_attempts", { user_id: "recent" })).not.toBeNull();
  });

  it("robots disallows admin paths and sitemap excludes admin routes", () => {
    const robots = robotsModule.default();
    const rules = Array.isArray(robots.rules) ? robots.rules : [robots.rules];
    const disallow = rules.flatMap((rule) => (Array.isArray(rule.disallow) ? rule.disallow : rule.disallow ? [rule.disallow] : []));
    expect(disallow).toEqual(expect.arrayContaining(["/admin", "/admin/", "/api/admin", "/api/admin/"]));

    const urls = sitemapModule.default().map((entry) => entry.url);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.some((url) => url.includes("/admin"))).toBe(false);
  });

  it("every admin page and API handler carries requirePlatformAdmin and client bundles contain no allowlist emails", () => {
    const webRoot = join(process.cwd(), "src");
    const adminRoot = join(webRoot, "app", "admin");
    const apiAdminRoot = join(webRoot, "app", "api", "admin");
    const pages: string[] = [];
    const routes: string[] = [];
    const clientFiles: string[] = [];
    function walk(dir: string, visit: (file: string) => void): void {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, visit);
        else if (/\.(ts|tsx)$/.test(name)) visit(full);
      }
    }
    walk(adminRoot, (file) => {
      if (file.endsWith("page.tsx") || file.endsWith("layout.tsx")) pages.push(file);
    });
    walk(apiAdminRoot, (file) => {
      if (file.endsWith("route.ts")) routes.push(file);
    });
    walk(webRoot, (file) => {
      const text = readFileSync(file, "utf8");
      if (text.trimStart().startsWith('"use client"')) {
        clientFiles.push(file);
        expect(text).not.toContain("@getlayers/admin-access");
      }
    });
    for (const page of pages) {
      expect(readFileSync(page, "utf8"), page).toContain("requirePlatformAdmin");
    }
    for (const route of routes) {
      const text = readFileSync(route, "utf8");
      expect(text, route).toContain("requirePlatformAdmin");
      const methods = (text.match(/export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/g) ?? []).length;
      const guards = (text.match(/await\s+requirePlatformAdmin\(/g) ?? []).length;
      expect(guards, route).toBeGreaterThanOrEqual(methods);
    }
    for (const file of clientFiles) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toContain("luckypal5002@gmail.com");
      expect(text, file).not.toContain("support@abhibhideveloper.tech");
    }
    const dashboard = readFileSync(join(webRoot, "app", "(dashboard)", "dashboard", "page.tsx"), "utf8");
    expect(dashboard).toContain("PlatformAdminOnly");
    const footer = readFileSync(join(webRoot, "components", "SiteFooter.tsx"), "utf8");
    expect(footer).toContain("PlatformAdminOnly");
  });
});
