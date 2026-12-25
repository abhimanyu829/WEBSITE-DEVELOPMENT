import { createHash, timingSafeEqual } from "node:crypto";
import { AppError } from "@getlayers/shared";
import { env } from "@/lib/env";

function secretMatches(provided: string | null | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function authorizeCron(request: Request): void {
  const secret = env.cronSecret;
  if (!secret) {
    throw new AppError("FORBIDDEN", "CRON_SECRET is not configured.", 503);
  }
  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  const header = request.headers.get("x-cron-secret");
  if (!secretMatches(bearer, secret) && !secretMatches(header, secret)) {
    throw new AppError("FORBIDDEN", "Invalid cron secret.", 401);
  }
}
