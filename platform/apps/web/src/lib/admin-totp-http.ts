import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { readEnv } from "@getlayers/shared/env";
import {
  ADMIN_TOTP_COOKIE_NAME,
  isTotpError,
  totpSessionCookieOptions,
  TotpError,
} from "@getlayers/admin-totp";
import { handleApiError } from "@/lib/http";

export function clientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || null;
  return request.headers.get("x-real-ip")?.trim() || null;
}

export function clientUserAgent(request: Request): string | null {
  return request.headers.get("user-agent") ?? null;
}

export function totpErrorResponse(error: unknown): Response {
  if (isTotpError(error)) {
    const headers: Record<string, string> = { "Cache-Control": "no-store" };
    if (error.retryAfterSeconds !== undefined) headers["Retry-After"] = String(error.retryAfterSeconds);
    const isLockout = error.code === "LOCKED_OUT";
    const message = isLockout
      ? "Your account is temporarily locked due to too many failed attempts. Contact support if you believe this is an error."
      : error.status >= 500
        ? "Something went wrong."
        : error.message;
    // Never include the internal TotpError code: callers must not learn
    // whether the device, code, replay check or enrollment check failed.
    return Response.json(
      {
        ok: false,
        error: message,
        ...(error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
      },
      { status: error.status, headers },
    );
  }
  return handleApiError(error);
}

export function setTotpCookie(response: NextResponse, rawToken: string, expiresAt: Date): NextResponse {
  response.cookies.set(ADMIN_TOTP_COOKIE_NAME, rawToken, totpSessionCookieOptions(expiresAt));
  return response;
}

export function clearTotpCookie(response: NextResponse): NextResponse {
  response.cookies.set(ADMIN_TOTP_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "strict",
    secure: (readEnv("NODE_ENV") ?? "").toLowerCase() === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export async function totpSessionTokenFromCookies(): Promise<string | null> {
  try {
    const cookieStore = await cookies();
    return cookieStore.get(ADMIN_TOTP_COOKIE_NAME)?.value ?? null;
  } catch {
    return null;
  }
}

export { TotpError };
