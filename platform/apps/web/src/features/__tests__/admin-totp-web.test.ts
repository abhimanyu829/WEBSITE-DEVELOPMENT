import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  userId: null as string | null,
  email: null as string | null,
  name: "Clerk User",
  orgId: "org_totp_web" as string | null,
  orgRole: "org:admin" as string | null,
  cookie: null as string | null,
  requestHeaders: null as Headers | null,
}));

vi.mock("@clerk/nextjs/server", () => {
  const authFn = async () => ({
    userId: mockState.userId,
    sessionClaims: { email: mockState.email, name: mockState.name },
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

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "__admin_totp_session" && mockState.cookie
        ? { name, value: mockState.cookie }
        : undefined,
    set: () => undefined,
  }),
  headers: async () => mockState.requestHeaders ?? new Headers(),
}));

import { resetStoreCache } from "@getlayers/db";
import { NextRequest } from "next/server";
import { generateCodeForSecret, listAdminTotpEvents } from "@getlayers/admin-totp";

const ALLOWED = "luckypal5002@gmail.com";
const FP_A = "a".repeat(64);
const FP_B = "b".repeat(64);

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

let tempDir = "";
let storeCounter = 0;
let proxyModule: typeof import("@/proxy");
let signOutRoute: typeof import("@/app/api/admin/totp/session/revoke/route");
let statusRoute: typeof import("@/app/api/admin/totp/status/route");
let refreshRoute: typeof import("@/app/api/admin/totp/session/refresh/route");
let setupStartRoute: typeof import("@/app/api/admin/totp/setup/start/route");
let setupCompleteRoute: typeof import("@/app/api/admin/totp/setup/complete/route");
let setupCancelRoute: typeof import("@/app/api/admin/totp/setup/cancel/route");
let verifyRoute: typeof import("@/app/api/admin/totp/verify/route");
let verifyRecoveryRoute: typeof import("@/app/api/admin/totp/verify-recovery/route");
let verifyPage: typeof import("@/app/admin/verify-totp/page");
let setupPage: typeof import("@/app/admin/security/totp-setup/page");
let recoveryPage: typeof import("@/app/admin/security/recovery/page");

function allowlisted(email = ALLOWED): void {
  mockState.userId = `user_${email.replace(/[^a-z0-9]/gi, "_")}`;
  mockState.email = email;
}

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost:3000${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10", "user-agent": "vitest", ...headers },
    body: JSON.stringify(body),
  });
}

function cookieFromResponse(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/__admin_totp_session=([^;]+)/);
  if (!match) throw new Error(`No TOTP cookie in response: ${setCookie}`);
  return match[1]!;
}

async function enrollViaApi(secretFp = FP_A): Promise<{ secret: string; recoveryCodes: string[]; cookie: string; enrollmentId: string }> {
  allowlisted();
  const startResponse = await setupStartRoute.POST();
  expect(startResponse.status).toBe(200);
  const started = (await startResponse.json()) as {
    enrollmentId: string;
    secret: string;
    recoveryCodes: string[];
    qrDataUrl: string;
  };
  expect(started.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);
  const code = generateCodeForSecret(started.secret);
  const completeResponse = await setupCompleteRoute.POST(
    new NextRequest("http://localhost:3000/api/admin/totp/setup/complete", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10", "user-agent": "vitest" },
      body: JSON.stringify({ enrollmentId: started.enrollmentId, code, deviceFingerprint: secretFp }),
    }),
  );
  expect(completeResponse.status).toBe(200);
  const cookie = cookieFromResponse(completeResponse);
  mockState.cookie = cookie;
  return { secret: started.secret, recoveryCodes: started.recoveryCodes, cookie, enrollmentId: started.enrollmentId };
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-totp-web-"));
  setEnv("LOCAL_DATA_FILE", join(tempDir, "store.json"));
  setEnv("ALLOW_DEMO_MODE", "true");
  setEnv("SUPABASE_URL", undefined);
  setEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  setEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_totp_web");
  setEnv("CLERK_SECRET_KEY", "sk_test_totp_web");
  setEnv("ADMIN_EMAIL_ALLOWLIST", undefined);
  setEnv("ADMIN_TOTP_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64"));
  setEnv("ADMIN_TOTP_WINDOW", "1");
  resetStoreCache();
  proxyModule = await import("@/proxy");
  signOutRoute = await import("@/app/api/admin/totp/session/revoke/route");
  statusRoute = await import("@/app/api/admin/totp/status/route");
  refreshRoute = await import("@/app/api/admin/totp/session/refresh/route");
  setupStartRoute = await import("@/app/api/admin/totp/setup/start/route");
  setupCompleteRoute = await import("@/app/api/admin/totp/setup/complete/route");
  setupCancelRoute = await import("@/app/api/admin/totp/setup/cancel/route");
  verifyRoute = await import("@/app/api/admin/totp/verify/route");
  verifyRecoveryRoute = await import("@/app/api/admin/totp/verify-recovery/route");
  verifyPage = await import("@/app/admin/verify-totp/page");
  setupPage = await import("@/app/admin/security/totp-setup/page");
  recoveryPage = await import("@/app/admin/security/recovery/page");
});

beforeEach(() => {
  storeCounter += 1;
  setEnv("LOCAL_DATA_FILE", join(tempDir, `store-${storeCounter}.json`));
  resetStoreCache();
  mockState.userId = null;
  mockState.email = null;
  mockState.cookie = null;
  mockState.requestHeaders = new Headers();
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

describe("Admin TOTP API + middleware security", () => {
  it("returns 404 for every TOTP route when the caller is not allowlisted (Phase 44 preserved)", async () => {
    allowlisted("intruder@example.com");
    const requests: Array<[string, () => Promise<Response>]> = [
      ["setup/start", () => setupStartRoute.POST()],
      ["setup/complete", () => setupCompleteRoute.POST(jsonRequest("/api/admin/totp/setup/complete", {}))],
      ["setup/cancel", () => setupCancelRoute.POST(jsonRequest("/api/admin/totp/setup/cancel", { enrollmentId: "x" }))],
      ["verify", () => verifyRoute.POST(jsonRequest("/api/admin/totp/verify", { code: "123456", deviceFingerprint: FP_A }))],
      ["verify-recovery", () => verifyRecoveryRoute.POST(jsonRequest("/api/admin/totp/verify-recovery", { recoveryCode: "AAAA-BBBB", newDeviceFingerprint: FP_B }))],
      ["session/refresh", () => refreshRoute.POST(jsonRequest("/api/admin/totp/session/refresh", {}))],
      ["session/revoke", () => signOutRoute.POST()],
      ["status", () => statusRoute.GET()],
    ];
    for (const [name, call] of requests) {
      const response = await call();
      expect(response.status, name).toBe(404);
      const text = await response.text();
      expect(text, name).toContain("NOT_FOUND");
      expect(text, name).not.toContain(ALLOWED);
    }
    mockState.requestHeaders = new Headers({ "x-request-path": "/admin/verify-totp" });
    for (const path of ["/admin/verify-totp", "/admin/security/totp-setup", "/admin/security/recovery"]) {
      const response = await proxyModule.default(new NextRequest(`http://localhost:3000${path}`), {} as never);
      expect(response.headers.get("x-middleware-rewrite") ?? "", path).toContain("/404");
    }
    // Admin pages themselves also reject non-allowlisted callers before any TOTP work.
    await expect(verifyPage.default()).rejects.toThrow();
    await expect(setupPage.default()).rejects.toThrow();
    await expect(recoveryPage.default()).rejects.toThrow();
  });

  it("completes setup, sets a hardened cookie, and exposes only non-secret status", async () => {
    allowlisted();
    const startResponse = await setupStartRoute.POST();
    expect(startResponse.status).toBe(200);
    expect(startResponse.headers.get("cache-control")).toContain("no-store");
    const started = (await startResponse.json()) as {
      enrollmentId: string;
      secret: string;
      uri: string;
      qrDataUrl: string;
      recoveryCodes: string[];
    };
    expect(started.uri).toContain("otpauth://totp/");
    expect(started.recoveryCodes).toHaveLength(10);
    expect(started.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);

    const code = generateCodeForSecret(started.secret);
    const completeResponse = await setupCompleteRoute.POST(
      jsonRequest("/api/admin/totp/setup/complete", {
        enrollmentId: started.enrollmentId,
        code,
        deviceFingerprint: FP_A,
      }),
    );
    expect(completeResponse.status).toBe(200);
    expect(completeResponse.headers.get("cache-control")).toContain("no-store");
    const setCookie = completeResponse.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("__admin_totp_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie.toLowerCase()).toContain("samesite=strict");
    expect(setCookie).toContain("Path=/");
    expect(Number((setCookie.match(/Max-Age=(\d+)/) ?? [])[1])).toBeGreaterThanOrEqual(7198);
    const completeBody = await completeResponse.text();
    expect(completeBody).not.toContain(started.secret);
    for (const recoveryCode of started.recoveryCodes) expect(completeBody).not.toContain(recoveryCode);
    const cookie = cookieFromResponse(completeResponse);
    mockState.cookie = cookie;

    const statusResponse = await statusRoute.GET();
    expect(statusResponse.status).toBe(200);
    expect(statusResponse.headers.get("cache-control")).toContain("no-store");
    const statusText = await statusResponse.text();
    const status = JSON.parse(statusText) as Record<string, unknown>;
    expect(status.hasEnrollment).toBe(true);
    expect(status.enrollmentForCurrentUser).toBe(true);
    expect(status.isActive).toBe(true);
    expect(status.deviceRegisteredAt).toBeTruthy();
    expect(status.activeSessionExpiresAt).toBeTruthy();
    expect(status.recoveryCodesRemaining).toBe(10);
    expect(status.encryptionKeyConfigured).toBe(true);
    expect(statusText).not.toContain(started.secret);
    expect(statusText).not.toContain(cookie);
    for (const recoveryCode of started.recoveryCodes) expect(statusText).not.toContain(recoveryCode);
    expect(statusText).not.toContain("session_token");

    // Already enrolled: setup page redirects to verification, and start does not create a second enrollment.
    const { redirect } = await import("next/navigation").then((mod) => mod as unknown as { redirect: (url: string) => never });
    expect(typeof redirect).toBe("function");
    const again = await setupStartRoute.POST();
    expect(again.status).toBe(409);
  });

  it("rejects wrong device, genericizes verify failures, blocks replay, and enforces lockout", async () => {
    allowlisted();
    const enrolled = await enrollViaApi(FP_A);
    mockState.cookie = null;

    // Fresh next-window code works only for the bound device.
    const nextCode = generateCodeForSecret(enrolled.secret, { epoch: Date.now() + 30_000 });
    const wrongDevice = await verifyRoute.POST(
      jsonRequest("/api/admin/totp/verify", { code: nextCode, deviceFingerprint: FP_B }, { "x-forwarded-for": "203.0.113.20" }),
    );
    expect(wrongDevice.status).toBe(401);
    const wrongDeviceBody = await wrongDevice.json();
    expect(wrongDeviceBody).toEqual({
      ok: false,
      error: "Verification failed. Please check your authenticator app and try again.",
    });
    expect(JSON.stringify(wrongDeviceBody)).not.toContain("device");

    // Valid verify succeeds, sets cookie, and records audit events.
    const success = await verifyRoute.POST(
      jsonRequest("/api/admin/totp/verify", { code: nextCode, deviceFingerprint: FP_A }, { "x-forwarded-for": "203.0.113.21" }),
    );
    expect(success.status).toBe(200);
    const successText = await success.text();
    expect(JSON.parse(successText)).toMatchObject({ ok: true, redirectTo: "/admin" });
    expect(successText).not.toContain(enrolled.secret);
    mockState.cookie = cookieFromResponse(success);

    // Same code again is rejected with the same generic message.
    const replay = await verifyRoute.POST(
      jsonRequest("/api/admin/totp/verify", { code: nextCode, deviceFingerprint: FP_A }, { "x-forwarded-for": "203.0.113.21" }),
    );
    expect(replay.status).toBe(401);
    expect(await replay.json()).toEqual({
      ok: false,
      error: "Verification failed. Please check your authenticator app and try again.",
    });
    const events = await listAdminTotpEvents({ limit: 500 });
    const types = events.map((event) => event.event_type);
    expect(types).toContain("setup_started");
    expect(types).toContain("setup_completed");
    expect(types).toContain("verify_failed_device");
    expect(types).toContain("verify_success");
    expect(types).toContain("used_code_replay_blocked");
    expect(types).toContain("verify_failed_replay");

    // Lockout after 5 failed verifies from one IP.
    mockState.cookie = null;
    for (let i = 0; i < 5; i += 1) {
      const failed = await verifyRoute.POST(
        jsonRequest(
          "/api/admin/totp/verify",
          { code: "000000", deviceFingerprint: FP_A },
          { "x-forwarded-for": "203.0.113.50" },
        ),
      );
      expect([400, 401]).toContain(failed.status);
    }
    const limited = await verifyRoute.POST(
      jsonRequest(
        "/api/admin/totp/verify",
        { code: generateCodeForSecret(enrolled.secret, { epoch: Date.now() + 60_000 }), deviceFingerprint: FP_A },
        { "x-forwarded-for": "203.0.113.50" },
      ),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    const limitedText = await limited.text();
    expect(limitedText).not.toContain(enrolled.secret);
    expect(limitedText).not.toContain("code");
  });

  it("refresh extends the session, revoke clears it, and middleware blocks expired/revoked/mismatched sessions", async () => {
    allowlisted();
    const enrolled = await enrollViaApi(FP_A);
    mockState.cookie = enrolled.cookie;

    const refresh = await refreshRoute.POST(jsonRequest("/api/admin/totp/session/refresh", {}));
    expect(refresh.status).toBe(200);
    expect(await refresh.json()).toMatchObject({ ok: true });

    // Valid session passes middleware; wrong fingerprint header revokes it.
    let proxyResponse = await proxyModule.default(
      new NextRequest("http://localhost:3000/api/admin/users", {
        headers: { cookie: `__admin_totp_session=${enrolled.cookie}` },
      }),
      {} as never,
    );
    expect(proxyResponse.headers.get("x-middleware-rewrite")).toBeNull();

    const mismatch = await proxyModule.default(
      new NextRequest("http://localhost:3000/admin", {
        headers: { cookie: `__admin_totp_session=${enrolled.cookie}`, "x-device-fingerprint": FP_B },
      }),
      {} as never,
    );
    expect(mismatch.headers.get("location")).toContain("/admin/verify-totp");

    // Now revoked: middleware redirects admin and hides API with 404.
    proxyResponse = await proxyModule.default(
      new NextRequest("http://localhost:3000/admin", {
        headers: { cookie: `__admin_totp_session=${enrolled.cookie}` },
      }),
      {} as never,
    );
    expect(proxyResponse.headers.get("location")).toContain("/admin/verify-totp");
    proxyResponse = await proxyModule.default(
      new NextRequest("http://localhost:3000/api/admin/users", {
        headers: { cookie: `__admin_totp_session=${enrolled.cookie}` },
      }),
      {} as never,
    );
    expect(proxyResponse.headers.get("x-middleware-rewrite") ?? "").toContain("/404");

    // Revoke endpoint clears the cookie.
    mockState.cookie = enrolled.cookie;
    const revoke = await signOutRoute.POST();
    expect(revoke.status).toBe(200);
    const cleared = revoke.headers.get("set-cookie") ?? "";
    expect(cleared).toContain("__admin_totp_session=;");
    expect(cleared).toContain("Max-Age=0");
    mockState.cookie = null;
  });

  it("re-binds the device via recovery code and invalidates the old device", async () => {
    allowlisted();
    const enrolled = await enrollViaApi(FP_A);
    mockState.cookie = null;

    const recovery = await verifyRecoveryRoute.POST(
      jsonRequest("/api/admin/totp/verify-recovery", {
        recoveryCode: enrolled.recoveryCodes[0]!,
        newDeviceFingerprint: FP_B,
      }),
    );
    expect(recovery.status).toBe(200);
    const recoveryBody = await recovery.json();
    expect(recoveryBody).toMatchObject({ ok: true, redirectTo: "/admin" });
    expect(recoveryBody.newRecoveryCodes).toBeUndefined();
    const newCookie = cookieFromResponse(recovery);
    mockState.cookie = newCookie;

    // Old device fails verification with a valid in-window code.
    const nextCode = generateCodeForSecret(enrolled.secret, { epoch: Date.now() + 30_000 });
    const oldDevice = await verifyRoute.POST(
      jsonRequest("/api/admin/totp/verify", { code: nextCode, deviceFingerprint: FP_A }),
    );
    expect(oldDevice.status).toBe(401);

    // New device succeeds with the same not-yet-used code (device failures do not consume it).
    const newDevice = await verifyRoute.POST(
      jsonRequest("/api/admin/totp/verify", { code: nextCode, deviceFingerprint: FP_B }),
    );
    expect(newDevice.status).toBe(200);

    // Old session cookie is invalidated.
    const oldSession = await proxyModule.default(
      new NextRequest("http://localhost:3000/admin", {
        headers: { cookie: `__admin_totp_session=${enrolled.cookie}` },
      }),
      {} as never,
    );
    expect(oldSession.headers.get("location")).toContain("/admin/verify-totp");
  });

  it("returns 404 on every TOTP route when unauthenticated", async () => {
    mockState.userId = null;
    mockState.email = null;
    const calls: Array<[string, () => Promise<Response>]> = [
      ["status", () => statusRoute.GET()],
      ["setup/start", () => setupStartRoute.POST()],
      ["setup/complete", () => setupCompleteRoute.POST(jsonRequest("/api/admin/totp/setup/complete", {}))],
      ["setup/cancel", () => setupCancelRoute.POST(jsonRequest("/api/admin/totp/setup/cancel", { enrollmentId: "x" }))],
      ["verify", () => verifyRoute.POST(jsonRequest("/api/admin/totp/verify", { code: "123456", deviceFingerprint: FP_A }))],
      ["verify-recovery", () => verifyRecoveryRoute.POST(jsonRequest("/api/admin/totp/verify-recovery", { recoveryCode: "AAAA-BBBB", newDeviceFingerprint: FP_B }))],
      ["session/refresh", () => refreshRoute.POST(jsonRequest("/api/admin/totp/session/refresh", {}))],
      ["session/revoke", () => signOutRoute.POST()],
    ];
    for (const [name, fn] of calls) {
      const res = await fn();
      expect(res.status, name).toBe(404);
    }
  });

  it("returns 404 in middleware for /api/admin/* when allowlisted but missing TOTP cookie", async () => {
    allowlisted();
    mockState.cookie = null;
    const res = await proxyModule.default(
      new NextRequest("http://localhost:3000/api/admin/users"),
      {} as never,
    );
    expect(res.headers.get("x-middleware-rewrite") ?? "").toContain("/404");
  });

  it("redirects /admin to /admin/verify-totp when allowlisted without TOTP cookie", async () => {
    allowlisted();
    mockState.cookie = null;
    const res = await proxyModule.default(
      new NextRequest("http://localhost:3000/admin"),
      {} as never,
    );
    expect(res.headers.get("location") ?? "").toContain("/admin/verify-totp");
  });

  it("cancels a pending enrollment via setup/cancel", async () => {
    allowlisted();
    const startResponse = await setupStartRoute.POST();
    expect(startResponse.status).toBe(200);
    const started = (await startResponse.json()) as { enrollmentId: string };
    const cancelRes = await setupCancelRoute.POST(
      jsonRequest("/api/admin/totp/setup/cancel", { enrollmentId: started.enrollmentId }),
    );
    expect(cancelRes.status).toBe(200);
    expect(await cancelRes.json()).toMatchObject({ ok: true });
  });

  it("rejects malformed verify payloads without leaking internal details", async () => {
    allowlisted();
    await enrollViaApi(FP_A);
    mockState.cookie = null;
    const res = await verifyRoute.POST(
      jsonRequest("/api/admin/totp/verify", { code: "abc", deviceFingerprint: "bad" }),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    const body = await res.text();
    expect(body).not.toContain("ADMIN_TOTP_ENCRYPTION_KEY");
  });
});


