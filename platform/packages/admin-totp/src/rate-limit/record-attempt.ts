import { getAdminTotpConfig } from "../config";
import type { AdminTotpRateLimitRow } from "../types";
import { getRateLimitRow, lockoutKey, rateLimitKey, writeRateLimitRow, type RateLimitKind, type RateLimitOptions } from "./check-rate-limit";
import {
  getRateLimitRedisClient,
  redisBumpCounter,
  redisClearCounter,
  redisSetLock,
} from "./redis-backend";

async function bump(
  key: string,
  windowMs: number,
  limit: number,
  lockoutMs: number,
  opts: RateLimitOptions,
  now: Date,
): Promise<AdminTotpRateLimitRow> {
  const existing = await getRateLimitRow(key, opts);
  const nowMs = now.getTime();
  const existingStart = existing ? Date.parse(existing.window_start) : NaN;
  const active = existing && Number.isFinite(existingStart) && nowMs - existingStart < windowMs;
  const existingLock = existing?.locked_until ? Date.parse(existing.locked_until) : NaN;
  const stillLocked = Number.isFinite(existingLock) && existingLock > nowMs;
  const count = active ? Number(existing?.count ?? 0) + 1 : 1;
  const windowStart = active ? existing!.window_start : now.toISOString();
  const lockedUntil = stillLocked
    ? existing!.locked_until
    : count >= limit
      ? new Date(nowMs + lockoutMs).toISOString()
      : null;
  const row: AdminTotpRateLimitRow = {
    key,
    window_start: windowStart,
    count,
    locked_until: lockedUntil,
    updated_at: now.toISOString(),
  };
  await writeRateLimitRow(key, { window_start: row.window_start, count: row.count, locked_until: row.locked_until, updated_at: row.updated_at }, opts);
  return row;
}

async function clear(key: string, opts: RateLimitOptions, now: Date): Promise<void> {
  const existing = await getRateLimitRow(key, opts);
  if (!existing) return;
  await writeRateLimitRow(key, { window_start: now.toISOString(), count: 0, locked_until: null, updated_at: now.toISOString() }, opts);
}

/** Record a failed or successful attempt in Redis (if configured) with DB fallback. */
export async function recordAttempt(
  kind: RateLimitKind,
  email: string,
  ip: string | null | undefined,
  success: boolean,
  opts: RateLimitOptions = {},
): Promise<void> {
  const cfg = getAdminTotpConfig();
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const normalizedEmail = email.toLowerCase();
  const normalizedIp = (ip ?? "").trim();
  const lockoutMs = cfg.lockoutMinutes * 60 * 1000;

  const redis = await getRateLimitRedisClient(opts.redis);
  if (redis) {
    try {
      if (success) {
        if (kind === "verify") {
          if (normalizedIp) await redisClearCounter(redis, rateLimitKey("verify", "ip", normalizedIp));
          await redisClearCounter(redis, rateLimitKey("verify", "email", normalizedEmail));
        } else if (kind === "recovery") {
          if (normalizedIp) await redisClearCounter(redis, rateLimitKey("recovery", "ip", normalizedIp));
        } else {
          await redisClearCounter(redis, rateLimitKey("setup", "email", normalizedEmail));
        }
      } else if (kind === "verify") {
        if (normalizedIp) {
          await redisBumpCounter(redis, rateLimitKey("verify", "ip", normalizedIp), 5 * 60 * 1000, cfg.maxAttemptsPer5MinIp, lockoutMs);
        }
        await redisBumpCounter(redis, rateLimitKey("verify", "email", normalizedEmail), 60 * 60 * 1000, cfg.maxAttemptsPerHourEmail, lockoutMs);
        const total = await redisBumpCounter(redis, rateLimitKey("verify", "total", normalizedEmail), 24 * 60 * 60 * 1000, cfg.maxTotalLockout, 24 * 60 * 60 * 1000);
        if (total >= cfg.maxTotalLockout) {
          await redisSetLock(redis, lockoutKey(normalizedEmail), 24 * 60 * 60 * 1000);
        }
      } else if (kind === "recovery") {
        if (normalizedIp) {
          await redisBumpCounter(redis, rateLimitKey("recovery", "ip", normalizedIp), 60 * 60 * 1000, cfg.recoveryMaxAttemptsPerHourIp, 60 * 60 * 1000);
        }
      } else {
        await redisBumpCounter(redis, rateLimitKey("setup", "email", normalizedEmail), 10 * 60 * 1000, 3, 10 * 60 * 1000);
      }
      return;
    } catch {
      // Fall back to DB-backed rate limiter when Redis is unavailable.
    }
  }

  if (success) {
    if (kind === "verify") {
      if (normalizedIp) await clear(rateLimitKey("verify", "ip", normalizedIp), opts, now);
      await clear(rateLimitKey("verify", "email", normalizedEmail), opts, now);
    } else if (kind === "recovery") {
      if (normalizedIp) await clear(rateLimitKey("recovery", "ip", normalizedIp), opts, now);
    } else {
      await clear(rateLimitKey("setup", "email", normalizedEmail), opts, now);
    }
    return;
  }

  if (kind === "verify") {
    if (normalizedIp) {
      await bump(rateLimitKey("verify", "ip", normalizedIp), 5 * 60 * 1000, cfg.maxAttemptsPer5MinIp, lockoutMs, opts, now);
    }
    await bump(rateLimitKey("verify", "email", normalizedEmail), 60 * 60 * 1000, cfg.maxAttemptsPerHourEmail, lockoutMs, opts, now);
    const total = await bump(rateLimitKey("verify", "total", normalizedEmail), 24 * 60 * 60 * 1000, cfg.maxTotalLockout, 24 * 60 * 60 * 1000, opts, now);
    if (total.count >= cfg.maxTotalLockout) {
      await writeRateLimitRow(
        lockoutKey(normalizedEmail),
        {
          window_start: total.window_start,
          count: total.count,
          locked_until: new Date(nowMs + 24 * 60 * 60 * 1000).toISOString(),
          updated_at: now.toISOString(),
        },
        opts,
      );
    }
  } else if (kind === "recovery") {
    if (normalizedIp) {
      await bump(rateLimitKey("recovery", "ip", normalizedIp), 60 * 60 * 1000, cfg.recoveryMaxAttemptsPerHourIp, 60 * 60 * 1000, opts, now);
    }
  } else {
    await bump(rateLimitKey("setup", "email", normalizedEmail), 10 * 60 * 1000, 3, 10 * 60 * 1000, opts, now);
  }
}

export async function clearRateLimit(key: string, opts: RateLimitOptions = {}): Promise<void> {
  await clear(key, opts, opts.now ?? new Date());
}
