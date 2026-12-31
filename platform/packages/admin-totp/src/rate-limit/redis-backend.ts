import { readEnv } from "@getlayers/shared/env";
import type { RateLimitResult } from "../types";

export interface RateLimitRedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, pxMode: "PX", ttlMs: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
  incr(key: string): Promise<number>;
  pexpire(key: string, ttlMs: number): Promise<unknown>;
  pttl(key: string): Promise<number>;
}

const KEY_PREFIX = "admin-totp:rl:";
const RETRY_COOLDOWN_MS = 60_000;

let injectedClient: RateLimitRedisClient | null | undefined;
let autoClient: RateLimitRedisClient | null = null;
let lastConnectFailureMs = 0;
let autoInitPromise: Promise<RateLimitRedisClient | null> | null = null;

function prefixed(key: string): string {
  return `${KEY_PREFIX}${key}`;
}

/** Inject a Redis client (or `null` to force DB-only fallback). Used by tests and custom runtimes. */
export function setRateLimitRedisClient(client: RateLimitRedisClient | null | undefined): void {
  injectedClient = client;
}

/** Reset cached auto-initialized Redis state. */
export function resetRateLimitRedisClient(): void {
  injectedClient = undefined;
  autoClient = null;
  lastConnectFailureMs = 0;
  autoInitPromise = null;
}

async function initAutoClient(): Promise<RateLimitRedisClient | null> {
  const url = readEnv("REDIS_URL")?.trim();
  if (!url) return null;
  if (Date.now() - lastConnectFailureMs < RETRY_COOLDOWN_MS) return null;
  try {
    // Dynamic import keeps Edge/Next webpack bundles free of Node-only `ioredis`.
    const loadModule = new Function("name", "return import(name)") as (name: string) => Promise<{ default?: new (url: string, opts: Record<string, unknown>) => RateLimitRedisClient }>;
    const mod = await loadModule("ioredis");
    const RedisCtor = mod?.default;
    if (typeof RedisCtor !== "function") {
      lastConnectFailureMs = Date.now();
      return null;
    }
    const client = new RedisCtor(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 1_500,
      commandTimeout: 1_000,
    });
    autoClient = client;
    return client;
  } catch {
    lastConnectFailureMs = Date.now();
    return null;
  }
}

export async function getRateLimitRedisClient(override?: RateLimitRedisClient | null): Promise<RateLimitRedisClient | null> {
  if (override !== undefined) return override;
  if (injectedClient !== undefined) return injectedClient;
  if (autoClient) return autoClient;
  if (!readEnv("REDIS_URL")?.trim()) return null;
  if (!autoInitPromise) {
    autoInitPromise = initAutoClient().finally(() => {
      autoInitPromise = null;
    });
  }
  return autoInitPromise;
}

function msToSeconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}

export async function redisCheckLock(
  client: RateLimitRedisClient,
  key: string,
  reason: NonNullable<RateLimitResult["reason"]>,
): Promise<RateLimitResult | null> {
  const raw = await client.get(prefixed(`lock:${key}`));
  if (!raw) return null;
  const ttl = await client.pttl(prefixed(`lock:${key}`));
  return {
    allowed: false,
    retryAfterSeconds: ttl > 0 ? msToSeconds(ttl) : 60,
    reason,
  };
}

export async function redisCheckCounter(
  client: RateLimitRedisClient,
  key: string,
  limit: number,
  reason: NonNullable<RateLimitResult["reason"]>,
): Promise<RateLimitResult | null> {
  const locked = await redisCheckLock(client, key, reason);
  if (locked) return locked;
  const raw = await client.get(prefixed(`cnt:${key}`));
  if (!raw) return null;
  const count = Number(raw);
  if (!Number.isFinite(count) || count < limit) return null;
  const ttl = await client.pttl(prefixed(`cnt:${key}`));
  return {
    allowed: false,
    retryAfterSeconds: ttl > 0 ? msToSeconds(ttl) : 60,
    reason,
  };
}

export async function redisBumpCounter(
  client: RateLimitRedisClient,
  key: string,
  windowMs: number,
  limit: number,
  lockoutMs: number,
): Promise<number> {
  const counterKey = prefixed(`cnt:${key}`);
  const count = await client.incr(counterKey);
  if (count === 1) {
    await client.pexpire(counterKey, windowMs);
  }
  if (count >= limit) {
    await client.set(prefixed(`lock:${key}`), "1", "PX", lockoutMs);
  }
  return count;
}

export async function redisSetLock(client: RateLimitRedisClient, key: string, lockoutMs: number): Promise<void> {
  await client.set(prefixed(`lock:${key}`), "1", "PX", lockoutMs);
}

export async function redisClearCounter(client: RateLimitRedisClient, key: string): Promise<void> {
  await client.del(prefixed(`cnt:${key}`));
  await client.del(prefixed(`lock:${key}`));
}

