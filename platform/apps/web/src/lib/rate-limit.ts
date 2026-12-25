import { AppError } from "@getlayers/shared";
import { env } from "@/lib/env";

interface Bucket {
  count: number;
  resetAt: number;
}

type RateLimitGlobal = typeof globalThis & { __getlayersRateBuckets?: Map<string, Bucket> };
const buckets: Map<string, Bucket> = ((globalThis as RateLimitGlobal).__getlayersRateBuckets ??= new Map());

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
}

async function upstashRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult | null> {
  const url = env.upstashRedisRestUrl;
  const token = env.upstashRedisRestToken;
  if (!url || !token) return null;
  const script = "local c = redis.call('INCR', KEYS[1]); if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end; return {c, redis.call('PTTL', KEYS[1])}";
  try {
    const response = await fetch(`${url.replace(/\/$/, "")}/eval`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify([script, 1, key, String(windowMs)]),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { result?: [number, number] };
    const count = Number(data.result?.[0] ?? 0);
    const pttl = Number(data.result?.[1] ?? windowMs);
    return { allowed: count <= limit, limit, remaining: Math.max(0, limit - count), resetAt: Date.now() + Math.max(1000, pttl) };
  } catch {
    return null;
  }
}

/**
 * Fixed-window limiter. Uses Upstash Redis when configured (multi-instance
 * safe) and falls back to an in-process map for local development.
 */
export async function checkRateLimit(key: string, limit: number, windowMs = 60_000): Promise<RateLimitResult> {
  const distributed = await upstashRateLimit(key, limit, windowMs);
  if (distributed) return distributed;
  if (env.isStrictProduction && env.upstashRedisRestUrl && env.upstashRedisRestToken) {
    throw new AppError("RATE_LIMITED", "Distributed rate limiter is temporarily unavailable. Try again shortly.", 503);
  }
  const now = Date.now();
  if (buckets.size > 10_000) {
    for (const [bucketKey, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(bucketKey);
    }
    while (buckets.size > 10_000) {
      const first = buckets.keys().next().value as string | undefined;
      if (!first) break;
      buckets.delete(first);
    }
  }
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    const bucket = { count: 1, resetAt: now + windowMs };
    buckets.set(key, bucket);
    return { allowed: true, limit, remaining: Math.max(0, limit - 1), resetAt: bucket.resetAt };
  }
  existing.count += 1;
  return { allowed: existing.count <= limit, limit, remaining: Math.max(0, limit - existing.count), resetAt: existing.resetAt };
}

export async function enforceRateLimit(key: string, limit: number, windowMs = 60_000, message = "Too many requests. Please wait a minute and try again."): Promise<void> {
  const result = await checkRateLimit(key, limit, windowMs);
  if (!result.allowed) {
    const retryAfter = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
    throw new AppError("RATE_LIMITED", message, 429, { retryAfterSeconds: retryAfter });
  }
}
