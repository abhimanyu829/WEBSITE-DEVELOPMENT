import { afterEach, describe, expect, it, vi } from "vitest";

const ORIGINAL = { ...process.env };

async function loadEnv(overrides: Record<string, string | undefined>) {
  vi.resetModules();
  process.env = { ...ORIGINAL, ...overrides };
  return import("../env");
}

afterEach(() => {
  process.env = { ...ORIGINAL };
  vi.resetModules();
});

describe("worker environment hardening", () => {
  it("rejects ALLOW_DEMO_MODE=true in production even when Redis/CRON secrets are present", async () => {
    await expect(
      loadEnv({
        NODE_ENV: "production",
        ALLOW_DEMO_MODE: "true",
        REDIS_URL: "rediss://redis.example:6379",
        CRON_SECRET: "worker-cron-secret",
        GETLAYERS_API_URL: "https://api.example.com",
      }),
    ).rejects.toThrow(/ALLOW_DEMO_MODE cannot be enabled in production/);
  });

  it("rejects plain http GETLAYERS_API_URL in production", async () => {
    await expect(
      loadEnv({
        NODE_ENV: "production",
        ALLOW_DEMO_MODE: "false",
        REDIS_URL: "rediss://redis.example:6379",
        CRON_SECRET: "worker-cron-secret",
        GETLAYERS_API_URL: "http://api.example.com",
      }),
    ).rejects.toThrow(/must use https in production/);
  });

  it("loads production with https API, Redis and cron secret while forcing demo mode off", async () => {
    const loaded = await loadEnv({
      NODE_ENV: "production",
      ALLOW_DEMO_MODE: "false",
      REDIS_URL: "rediss://redis.example:6379",
      CRON_SECRET: "worker-cron-secret",
      GETLAYERS_API_URL: "https://api.example.com",
    });
    expect(loaded.env.isDemoMode).toBe(false);
    expect(loaded.env.apiUrl).toBe("https://api.example.com");
  });
});
