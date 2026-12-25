import { getStore, SupabaseStore } from "@getlayers/db";
import { env } from "./env";

export type CheckState = "ok" | "error" | "not_configured" | "demo_local";

export interface HealthReport {
  status: "ok" | "degraded";
  version: string;
  service: string;
  checks: {
    database: CheckState;
    redis: CheckState;
  };
  timestamp: string;
}

async function checkDatabase(): Promise<CheckState> {
  try {
    const store = getStore();
    if (store instanceof SupabaseStore) return (await store.healthcheck()) ? "ok" : "error";
    const count = await store.count("organizations");
    return count >= 0 ? "demo_local" : "error";
  } catch {
    return "error";
  }
}

async function checkRedis(): Promise<CheckState> {
  const url = env.upstashRedisRestUrl;
  const token = env.upstashRedisRestToken;
  if (!url || !token) return "not_configured";
  try {
    const response = await fetch(`${url.replace(/\/$/, "")}/ping`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    return response.ok ? "ok" : "error";
  } catch {
    return "error";
  }
}

/**
 * Performs the dependency checks used by /health and /health/ready.
 * In strict production mode missing Redis is a failure; in demo mode a local
 * JSON store and unconfigured Redis are reported honestly and treated as ready.
 */
export async function checkHealth(options: { deep?: boolean } = {}): Promise<HealthReport> {
  const checks = options.deep
    ? { database: await checkDatabase(), redis: await checkRedis() }
    : ({ database: "ok" as CheckState, redis: "ok" as CheckState });
  const degraded =
    checks.database === "error" || checks.redis === "error" || (env.isStrictProduction && (checks.database !== "ok" || checks.redis !== "ok"));
  return {
    status: degraded ? "degraded" : "ok",
    version: env.gitSha,
    service: env.serviceName,
    checks,
    timestamp: new Date().toISOString(),
  };
}
