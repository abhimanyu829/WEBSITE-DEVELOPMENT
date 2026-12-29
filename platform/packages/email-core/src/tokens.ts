import { createHmac, timingSafeEqual } from "node:crypto";
import { readEnv } from "@getlayers/shared/env";

export function keyFor(purpose: "tracking" | "unsubscribe"): string | null {
  if (purpose === "tracking") return readEnv("EMAIL_TRACKING_SIGNING_KEY") ?? null;
  return readEnv("EMAIL_UNSUBSCRIBE_SIGNING_KEY") ?? null;
}

export function hmac(input: string, secret: string): string {
  return createHmac("sha256", secret).update(input).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  try {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

export function signPayload(purpose: "tracking" | "unsubscribe", payload: Record<string, unknown>, secretOverride?: string): string | null {
  const secret = secretOverride ?? keyFor(purpose);
  if (!secret) return null;
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${data}.${hmac(`${purpose}.${data}`, secret)}`;
}

export function verifyPayload(purpose: "tracking" | "unsubscribe", token: string | null | undefined, secretOverride?: string): Record<string, unknown> | null {
  if (!token || !token.includes(".")) return null;
  const secret = secretOverride ?? keyFor(purpose);
  if (!secret) return null;
  const [data, signature] = token.split(".");
  if (!data || !signature) return null;
  if (!safeEqual(hmac(`${purpose}.${data}`, secret), signature)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createUnsubscribeToken(input: { userId?: string | null; email: string; orgId?: string | null }): string | null {
  return signPayload("unsubscribe", { u: input.userId ?? null, e: input.email.toLowerCase(), o: input.orgId ?? null, t: Date.now() });
}

export function verifyUnsubscribeToken(token: string | null | undefined): { userId: string | null; email: string; orgId: string | null } | null {
  const payload = verifyPayload("unsubscribe", token);
  if (!payload || typeof payload.e !== "string") return null;
  return {
    userId: typeof payload.u === "string" ? payload.u : null,
    email: payload.e.toLowerCase(),
    orgId: typeof payload.o === "string" ? payload.o : null,
  };
}

export function createTrackingToken(messageId: string, kind: "open" | "click"): string | null {
  return signPayload("tracking", { m: messageId, k: kind });
}

export function verifyTrackingToken(messageId: string, kind: "open" | "click", token: string | null | undefined): boolean {
  const payload = verifyPayload("tracking", token);
  return Boolean(payload && payload.m === messageId && payload.k === kind);
}

export function verifyHmacSignature(secret: string | undefined, timestamp: string | null | undefined, rawBody: string, provided: string | null | undefined, toleranceSeconds = 300): boolean {
  if (!secret || !provided) return false;
  const ts = Number(timestamp);
  if (timestamp !== undefined && timestamp !== null && timestamp !== "") {
    if (!Number.isFinite(ts)) return false;
    if (Math.abs(Math.floor(Date.now() / 1000) - ts) > toleranceSeconds) return false;
  }
  const candidates = provided.split(/[,\s]+/).map((entry) => entry.trim()).filter(Boolean);
  const expectedBodies = timestamp ? [`${timestamp}.${rawBody}`, rawBody] : [rawBody];
  for (const body of expectedBodies) {
    const expected = createHmac("sha256", secret).update(body).digest("hex");
    const expectedBase64 = createHmac("sha256", secret).update(body).digest("base64");
    for (const candidate of candidates) {
      const normalized = candidate.replace(/^v\d[=,]/, "").replace(/^sha256=/, "");
      if (safeEqual(expected, normalized) || safeEqual(expectedBase64, normalized)) return true;
    }
  }
  return false;
}
