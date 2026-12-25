import { describe, expect, it } from "vitest";
import { EnvValidationError } from "@getlayers/config/env";
import { parseWebEnv } from "../env";

const strictEnv = {
  NODE_ENV: "production",
  NEXT_PUBLIC_APP_URL: "https://studio.example.com",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_x",
  CLERK_SECRET_KEY: "sk_live_x",
  CLERK_WEBHOOK_SIGNING_SECRET: "whsec_clerk_x",
  SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  RAZORPAY_KEY_ID: "rzp_live_x",
  RAZORPAY_KEY_SECRET: "rzp_secret_x",
  RAZORPAY_WEBHOOK_SECRET: "whsec_x",
  MCP_INTERNAL_SECRET: "internal-secret-1234567890",
  PREVIEW_TOKEN_SECRET: "preview-secret-1234567890",
  CRON_SECRET: "cron-secret-1234567890",
  UPSTASH_REDIS_REST_URL: "https://redis.example.com",
  UPSTASH_REDIS_REST_TOKEN: "upstash-token",
};

describe("web env validation", () => {
  it("defaults to zero-config demo mode outside production", () => {
    const env = parseWebEnv({ NODE_ENV: "development" });
    expect(env.isDemoMode).toBe(true);
    expect(env.isStrictProduction).toBe(false);
    expect(env.appUrl).toBe("http://localhost:3000");
    expect(env.mcpPublicUrl).toBe("http://localhost:3001/mcp");
  });

  it("fails fast in production when required variables are missing", () => {
    let caught: unknown;
    try {
      parseWebEnv({ NODE_ENV: "production" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    const message = (caught as Error).message;
    expect(message).toContain("CLERK_SECRET_KEY");
    expect(message).toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(message).toContain("RAZORPAY_WEBHOOK_SECRET");
    expect(message).toContain("UPSTASH_REDIS_REST_URL");
  });

  it("validates a complete production environment", () => {
    const env = parseWebEnv(strictEnv);
    expect(env.isStrictProduction).toBe(true);
    expect(env.isDemoMode).toBe(false);
    expect(env.clerkSecretKey).toBe("sk_live_x");
    expect(env.supabaseUrl).toBe("https://project.supabase.co");
  });

  it("allows an explicit demo build in production (ALLOW_DEMO_MODE=true)", () => {
    const env = parseWebEnv({ NODE_ENV: "production", ALLOW_DEMO_MODE: "true" });
    expect(env.isDemoMode).toBe(true);
    expect(env.isStrictProduction).toBe(false);
  });

  it("reports the specific invalid variable when a URL is malformed", () => {
    expect(() => parseWebEnv({ ...strictEnv, SUPABASE_URL: "not-a-url" })).toThrow(/SUPABASE_URL/);
  });
});
