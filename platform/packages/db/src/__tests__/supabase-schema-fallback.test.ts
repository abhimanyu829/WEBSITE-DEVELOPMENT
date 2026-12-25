import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DEMO_ORG_ID } from "../seed";
import { SupabaseStore } from "../supabase";

let tempDir = "";
const originalEnv = new Map<string, string | undefined>();
const originalFetch = globalThis.fetch;

function setTrackedEnv(key: string, value: string | undefined): void {
  if (!originalEnv.has(key)) originalEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function restoreEnv(): void {
  for (const [key, value] of originalEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  originalEnv.clear();
}

function mockMissingSchemaFetch(): void {
  vi.stubGlobal("fetch", async () =>
    new Response(JSON.stringify({ code: "PGRST205", message: "Could not find the table 'public.profiles' in the schema cache" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-supabase-fallback-"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.fetch = originalFetch;
  restoreEnv();
});

afterAll(() => {
  restoreEnv();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("SupabaseStore schema cache fallback in demo mode", () => {
  it("transparently falls back to the local demo store when Supabase tables are not migrated", async () => {
    setTrackedEnv("LOCAL_DATA_FILE", join(tempDir, "demo-store.json"));
    setTrackedEnv("ALLOW_DEMO_MODE", "true");
    mockMissingSchemaFetch();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const store = new SupabaseStore("https://unmigrated.supabase.co", "service-role-key");
      expect(store.backend).toBe("supabase");

      const org = await store.getOrg(DEMO_ORG_ID);
      expect(org?.id).toBe(DEMO_ORG_ID);
      expect(store.backend).toBe("local");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("falling back to the local demo store"));

      const profile = await store.getOne<Record<string, unknown>>("profiles", { id: "any-profile" });
      expect(profile).toBeNull();
      expect(await store.healthcheck()).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("fails closed instead of falling back when demo mode is disabled", async () => {
    setTrackedEnv("LOCAL_DATA_FILE", join(tempDir, "prod-store.json"));
    setTrackedEnv("ALLOW_DEMO_MODE", "false");
    setTrackedEnv("NODE_ENV", "production");
    mockMissingSchemaFetch();
    const store = new SupabaseStore("https://unmigrated.supabase.co", "service-role-key");
    await expect(store.getOne("profiles", { id: "missing" })).rejects.toThrow(/Could not find the table 'public\.profiles' in the schema cache/);
    expect(store.backend).toBe("supabase");
  });
});
