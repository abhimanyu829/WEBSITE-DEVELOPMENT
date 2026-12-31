import { getStore, type BaseStore } from "@getlayers/db";
import { getAdminTotpConfig } from "../config";
import type { AdminTotpRateLimitRow, RateLimitResult } from "../types";
import {
  getRateLimitRedisClient,
  redisCheckCounter,
  redisCheckLock,
  type RateLimitRedisClient,
} from "./redis-backend";

export type RateLimitKind = "verify" | "recovery" | "setup";

export interface RateLimitOptions {
  store?: BaseStore;
  now?: Date;
  redis?: RateLimitRedisClient | null;
}

export function lockoutKey(email: string): string {
  return `lockout:email:${email.toLowerCase()}`;
}

export function rateLimitKey(kind: RateLimitKind, scope: "ip" | "email" | "total", value: string): string {
  return `${kind}:${scope}:${value.toLowerCase()}`;
}

export async function getRateLimitRow(key: string, opts: RateLimitOptions = {}): Promise<AdminTotpRateLimitRow | null> {
  const store = opts.store ?? getStore();
  return store.getOne<AdminTotpRateLimitRow>("admin_totp_rate_limits", { key });
}

export async function writeRateLimitRow(key: string, patch: Omit<AdminTotpRateLimitRow, "key">, opts: RateLimitOptions = {}): Promise<void> {
  const store = opts.store ?? getStore();
  const existing = await getRateLimitRow(key, { ...(opts.store ? { store: opts.store } : {}), ...(opts.now ? { now: opts.now } : {}) });
  if (existing) {
    await store.updateRows("admin_totp_rate_limits", { key }, patch);
  } else {
    await store.insertRow("admin_totp_rate_limits", { key, ...patch });
  }
}

function retryAfterSeconds(untilMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((untilMs - nowMs) / 1000));
}

function lockedResult(row: AdminTotpRateLimitRow | null, nowMs: number, reason: NonNullable<RateLimitResult["reason"]>): RateLimitResult | null {
  if (!row?.locked_until) return null;
  const until = Date.parse(row.locked_until);
  if (Number.isFinite(until) && until > nowMs) {
    return { allowed: false, retryAfterSeconds: retryAfterSeconds(until, nowMs), reason };
  }
  return null;
}

function windowActive(row: AdminTotpRateLimitRow | null, windowMs: number, nowMs: number): boolean {
  if (!row) return false;
  const start = Date.parse(row.window_start);
  return Number.isFinite(start) && nowMs - start < windowMs;
}

/**
 * Checks all applicable TOTP rate limits and lockouts. Uses Redis when
 * configured and reachable, with automatic DB-backed fallback so local JSON
 * and Supabase deployments remain fail-closed without Redis.
 */
export async function checkRateLimit(
  kind: RateLimitKind,
  email: string,
  ip: string | null | undefined,
  opts: RateLimitOptions = {},
): Promise<RateLimitResult> {
  const cfg = getAdminTotpConfig();
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const normalizedEmail = email.toLowerCase();
  const normalizedIp = (ip ?? "").trim();

  const redis = await getRateLimitRedisClient(opts.redis);
  if (redis) {
    try {
      const globalLock = await redisCheckLock(redis, lockoutKey(normalizedEmail), "lockout");
      if (globalLock) return globalLock;
      if (kind === "recovery") {
        if (normalizedIp) {
          const hit = await redisCheckCounter(redis, rateLimitKey("recovery", "ip", normalizedIp), cfg.recoveryMaxAttemptsPerHourIp, "recovery_limit");
          if (hit) return hit;
        }
        return { allowed: true };
      }
      if (kind === "setup") {
        const hit = await redisCheckCounter(redis, rateLimitKey("setup", "email", normalizedEmail), 3, "email_limit");
        if (hit) return hit;
        return { allowed: true };
      }
      if (normalizedIp) {
        const ipHit = await redisCheckCounter(redis, rateLimitKey("verify", "ip", normalizedIp), cfg.maxAttemptsPer5MinIp, "ip_limit");
        if (ipHit) return ipHit;
      }
      const emailHit = await redisCheckCounter(redis, rateLimitKey("verify", "email", normalizedEmail), cfg.maxAttemptsPerHourEmail, "email_limit");
      if (emailHit) return emailHit;
      return { allowed: true };
    } catch {
      // Fall back to DB-backed rate limiter when Redis is unavailable.
    }
  }

  const globalLock = lockedResult(await getRateLimitRow(lockoutKey(normalizedEmail), opts), nowMs, "lockout");
  if (globalLock) return globalLock;

  if (kind === "recovery") {
    if (normalizedIp) {
      const row = await getRateLimitRow(rateLimitKey("recovery", "ip", normalizedIp), opts);
      const locked = lockedResult(row, nowMs, "recovery_limit");
      if (locked) return locked;
      if (windowActive(row, 60 * 60 * 1000, nowMs) && Number(row?.count ?? 0) >= cfg.recoveryMaxAttemptsPerHourIp) {
        const until = Date.parse(row!.window_start) + 60 * 60 * 1000;
        return { allowed: false, retryAfterSeconds: retryAfterSeconds(until, nowMs), reason: "recovery_limit" };
      }
    }
    return { allowed: true };
  }

  if (kind === "setup") {
    const row = await getRateLimitRow(rateLimitKey("setup", "email", normalizedEmail), opts);
    const locked = lockedResult(row, nowMs, "email_limit");
    if (locked) return locked;
    if (windowActive(row, 10 * 60 * 1000, nowMs) && Number(row?.count ?? 0) >= 3) {
      const until = Date.parse(row!.window_start) + 10 * 60 * 1000;
      return { allowed: false, retryAfterSeconds: retryAfterSeconds(until, nowMs), reason: "email_limit" };
    }
    return { allowed: true };
  }

  // verify
  if (normalizedIp) {
    const ipRow = await getRateLimitRow(rateLimitKey("verify", "ip", normalizedIp), opts);
    const locked = lockedResult(ipRow, nowMs, "ip_limit");
    if (locked) return locked;
    if (windowActive(ipRow, 5 * 60 * 1000, nowMs) && Number(ipRow?.count ?? 0) >= cfg.maxAttemptsPer5MinIp) {
      const until = Date.parse(ipRow!.window_start) + 5 * 60 * 1000;
      return { allowed: false, retryAfterSeconds: retryAfterSeconds(until, nowMs), reason: "ip_limit" };
    }
  }
  const emailRow = await getRateLimitRow(rateLimitKey("verify", "email", normalizedEmail), opts);
  const emailLocked = lockedResult(emailRow, nowMs, "email_limit");
  if (emailLocked) return emailLocked;
  if (windowActive(emailRow, 60 * 60 * 1000, nowMs) && Number(emailRow?.count ?? 0) >= cfg.maxAttemptsPerHourEmail) {
    const until = Date.parse(emailRow!.window_start) + 60 * 60 * 1000;
    return { allowed: false, retryAfterSeconds: retryAfterSeconds(until, nowMs), reason: "email_limit" };
  }
  return { allowed: true };
}
