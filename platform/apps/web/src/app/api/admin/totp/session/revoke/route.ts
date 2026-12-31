import { NextResponse } from "next/server";
import { revokeSessionByToken } from "@getlayers/admin-totp";
import { requirePlatformAdmin } from "@/lib/auth";
import { clearTotpCookie, totpErrorResponse, totpSessionTokenFromCookies } from "@/lib/admin-totp-http";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    await requirePlatformAdmin();
    const token = await totpSessionTokenFromCookies();
    if (token) await revokeSessionByToken(token, "logout");
    const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    return clearTotpCookie(response);
  } catch (error) {
    return totpErrorResponse(error);
  }
}
