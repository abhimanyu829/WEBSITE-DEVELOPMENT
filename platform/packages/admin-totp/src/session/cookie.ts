import { readEnv } from "@getlayers/shared/env";

export const ADMIN_TOTP_COOKIE_NAME = "__admin_totp_session";

export interface TotpCookieOptions {
  httpOnly: true;
  sameSite: "strict";
  secure: boolean;
  path: "/";
  maxAge: number;
}

/** Cookie attributes for the TOTP session. Raw token value is supplied by the route. */
export function totpSessionCookieOptions(expiresAt: Date, now = new Date()): TotpCookieOptions {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
  return {
    httpOnly: true,
    sameSite: "strict",
    secure: (readEnv("NODE_ENV") ?? "").toLowerCase() === "production",
    path: "/",
    maxAge,
  };
}
