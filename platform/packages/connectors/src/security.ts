import { createHmac, timingSafeEqual } from "node:crypto";
import { ConnectorError } from "./errors";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length || ab.length === 0) return false;
  try {
    return timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}

/** Provider-specific webhook signature verification. Fails closed on any mismatch or missing secret. */
export function verifyConnectorWebhook(input: { provider: "github" | "stripe" | "generic"; rawBody: string; signature: string | null; secret: string; timestamp?: string | null; nowMs?: number }): boolean {
  if (!input.signature || !input.secret) return false;
  if (input.provider === "github") {
    if (!input.signature.startsWith("sha256=")) return false;
    const expected = `sha256=${createHmac("sha256", input.secret).update(input.rawBody).digest("hex")}`;
    return safeEqual(expected, input.signature);
  }
  if (input.provider === "stripe") {
    const parts = input.signature.split(",").map((part) => part.trim().split("="));
    const timestamp = parts.find((p) => p[0] === "t")?.[1];
    const signatures = parts.filter((p) => p[0] === "v1").map((p) => p[1] ?? "");
    if (!timestamp || signatures.length === 0) return false;
    const now = input.nowMs ?? Date.now();
    if (Math.abs(now - Number(timestamp) * 1000) > 5 * 60 * 1000) return false;
    const expected = createHmac("sha256", input.secret).update(`${timestamp}.${input.rawBody}`).digest("hex");
    return signatures.some((sig) => safeEqual(expected, sig));
  }
  const expected = createHmac("sha256", input.secret).update(input.rawBody).digest("hex");
  return safeEqual(expected, input.signature);
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface Bucket {
  timestamps: number[];
}

const buckets = new Map<string, Bucket>();

/** Fixed-window in-memory fallback limiter per connection. Distributed limiters use Redis/Upstash in the BFF. */
export function checkConnectionRateLimit(input: { connectionId: string; limit: number; windowSeconds: number; nowMs?: number }): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = input.nowMs ?? Date.now();
  const windowMs = Math.max(1, input.windowSeconds) * 1000;
  const bucket = buckets.get(input.connectionId) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < windowMs);
  if (bucket.timestamps.length >= input.limit) {
    const oldest = bucket.timestamps[0] ?? now;
    buckets.set(input.connectionId, bucket);
    return { allowed: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)) };
  }
  bucket.timestamps.push(now);
  buckets.set(input.connectionId, bucket);
  return { allowed: true, remaining: Math.max(0, input.limit - bucket.timestamps.length), retryAfterSeconds: 0 };
}

export function resetRateLimits(): void {
  buckets.clear();
}

export function assertRateLimit(connectionId: string, limit: number, windowSeconds: number): void {
  const result = checkConnectionRateLimit({ connectionId, limit, windowSeconds });
  if (!result.allowed) {
    throw new ConnectorError("RATE_LIMITED", `Rate limited. Retry in ${result.retryAfterSeconds} seconds.`, 429, { retryAfterSeconds: result.retryAfterSeconds });
  }
}
