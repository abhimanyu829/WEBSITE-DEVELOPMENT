import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  userId: null as string | null,
  user: null as { primaryEmailAddressId: string | null; emailAddresses: Array<{ id: string; emailAddress: string }> } | null,
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: mockState.userId, sessionClaims: { platform_admin: true } }),
  currentUser: async () => mockState.user,
}));

import { getStore, resetStoreCache } from "@getlayers/db";
import { getAdminAllowlist, DEFAULT_ADMIN_EMAILS } from "../allowlist";
import { isPlatformAdminEmail } from "../is-platform-admin";
import { NotFoundError } from "../errors";
import { logAdminAccessAttempt, listAdminAccessAttempts } from "../audit";
import { requirePlatformAdmin } from "../guard";

let tempDir = "";
const originalEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined): void {
  if (!originalEnv.has(key)) originalEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-admin-access-"));
  setEnv("LOCAL_DATA_FILE", join(tempDir, "store.json"));
  setEnv("ALLOW_DEMO_MODE", "true");
  setEnv("SUPABASE_URL", undefined);
  setEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  resetStoreCache();
});

beforeEach(() => {
  mockState.userId = null;
  mockState.user = null;
  setEnv("ADMIN_EMAIL_ALLOWLIST", undefined);
  resetStoreCache();
});

afterEach(() => {
  vi.clearAllMocks();
});

afterAll(() => {
  for (const [key, value] of originalEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetStoreCache();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("admin allowlist", () => {
  it("returns both hardcoded defaults when ADMIN_EMAIL_ALLOWLIST is unset", () => {
    expect(getAdminAllowlist()).toEqual(["luckypal5002@gmail.com", "support@abhibhideveloper.tech"]);
    expect(DEFAULT_ADMIN_EMAILS).toEqual(["luckypal5002@gmail.com", "support@abhibhideveloper.tech"]);
  });

  it("adds env emails, lowercases, trims and dedupes without removing defaults", () => {
    setEnv("ADMIN_EMAIL_ALLOWLIST", "  Extra@Example.com , luckypal5002@gmail.com, extra@example.com, Second@Example.com ");
    expect(getAdminAllowlist()).toEqual([
      "luckypal5002@gmail.com",
      "support@abhibhideveloper.tech",
      "extra@example.com",
      "second@example.com",
    ]);
  });

  it("recognises only allowlisted emails case-insensitively and rejects null/empty", () => {
    expect(isPlatformAdminEmail("luckypal5002@gmail.com")).toBe(true);
    expect(isPlatformAdminEmail("  Support@ABHIBHIDeveloper.Tech ")).toBe(true);
    expect(isPlatformAdminEmail("random@user.com")).toBe(false);
    expect(isPlatformAdminEmail(null)).toBe(false);
    expect(isPlatformAdminEmail(undefined)).toBe(false);
    expect(isPlatformAdminEmail("   ")).toBe(false);
    setEnv("ADMIN_EMAIL_ALLOWLIST", "attacker@evil.com");
    expect(isPlatformAdminEmail("attacker@evil.com")).toBe(true);
    expect(isPlatformAdminEmail("luckypal5002@gmail.com")).toBe(true);
    expect(isPlatformAdminEmail("support@abhibhideveloper.tech")).toBe(true);
  });
});

describe("requirePlatformAdmin (Clerk)", () => {
  it("throws 404 for unauthenticated and logs unauthenticated attempt", async () => {
    await expect(requirePlatformAdmin({ path: "/admin/users", method: "GET" })).rejects.toBeInstanceOf(NotFoundError);
    const rows = await listAdminAccessAttempts();
    expect(rows[0]).toMatchObject({ outcome: "unauthenticated", path: "/admin/users", method: "GET", email: null });
    await expect(requirePlatformAdmin()).rejects.toMatchObject({ status: 404 });
  });

  it("throws 404 for non-allowlisted users even with a stale platform_admin claim", async () => {
    mockState.userId = "user_attacker";
    mockState.user = { primaryEmailAddressId: "e1", emailAddresses: [{ id: "e1", emailAddress: "Attacker@Evil.com" }] };
    await expect(requirePlatformAdmin({ path: "/api/admin/users", method: "POST" })).rejects.toMatchObject({ name: "NotFoundError", status: 404 });
    const rows = await listAdminAccessAttempts({ outcome: "not_allowlisted" });
    expect(rows[0]).toMatchObject({ user_id: "user_attacker", email: "attacker@evil.com", path: "/api/admin/users", method: "POST", outcome: "not_allowlisted" });
  });

  it("returns context and logs granted for allowlisted users", async () => {
    mockState.userId = "user_admin";
    mockState.user = { primaryEmailAddressId: "e1", emailAddresses: [{ id: "e1", emailAddress: "luckypal5002@gmail.com" }] };
    const context = await requirePlatformAdmin({ path: "/admin", method: "GET" });
    expect(context).toEqual({ userId: "user_admin", email: "luckypal5002@gmail.com" });
    const rows = await listAdminAccessAttempts({ outcome: "granted" });
    expect(rows.some((row) => row.user_id === "user_admin" && row.email === "luckypal5002@gmail.com")).toBe(true);
  });

  it("logs only the attempted email, never the allowlist itself", async () => {
    mockState.userId = "user_other";
    mockState.user = { primaryEmailAddressId: "e1", emailAddresses: [{ id: "e1", emailAddress: "other@example.com" }] };
    await expect(requirePlatformAdmin()).rejects.toBeInstanceOf(NotFoundError);
    const row = (await getStore().getOne<Record<string, unknown>>("admin_access_attempts", { email: "other@example.com" }))!;
    expect(row).toBeTruthy();
    const text = JSON.stringify(row);
    expect(text).toContain("other@example.com");
    expect(text).not.toContain("luckypal5002@gmail.com");
    expect(text).not.toContain("support@abhibhideveloper.tech");
  });
});

describe("admin access attempt audit", () => {
  it("records all outcomes and extracts request metadata", async () => {
    const request = new Request("http://localhost/admin", {
      method: "POST",
      headers: {
        "x-forwarded-for": "203.0.113.9, 10.0.0.1",
        "user-agent": "vitest-agent",
      },
    });
    for (const outcome of ["granted", "not_allowlisted", "unauthenticated", "middleware_denied"] as const) {
      const result = await logAdminAccessAttempt({ outcome, path: `/admin/${outcome}`, method: "post", userId: "u1", email: "Test@Example.com", request });
      expect(result.logged).toBe(true);
    }
    const rows = await listAdminAccessAttempts({ email: "test@example.com" });
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row).toMatchObject({ user_id: "u1", email: "test@example.com", ip: "203.0.113.9", user_agent: "vitest-agent", method: "POST" });
    }
    expect((await listAdminAccessAttempts({ outcome: "middleware_denied" })).every((row) => row.outcome === "middleware_denied")).toBe(true);
    expect((await listAdminAccessAttempts({ ip: "203.0.113.9" })).length).toBe(4);
  });

  it("is best-effort and does not throw when the store write fails", async () => {
    const failingStore = {
      insertRow: async () => {
        throw new Error("store unavailable");
      },
    } as unknown as Parameters<typeof logAdminAccessAttempt>[0] extends infer T ? T extends { store?: infer S } ? NonNullable<S> : never : never;
    await expect(logAdminAccessAttempt({ outcome: "unauthenticated", store: failingStore })).resolves.toEqual({ logged: false });
  });
});
