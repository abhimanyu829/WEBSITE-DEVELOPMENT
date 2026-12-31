import { NextResponse } from "next/server";
import { getAdminTotpStatus } from "@getlayers/admin-totp";
import { requirePlatformAdmin } from "@/lib/auth";
import { totpErrorResponse, totpSessionTokenFromCookies } from "@/lib/admin-totp-http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    const token = await totpSessionTokenFromCookies();
    const status = await getAdminTotpStatus(auth.email, { sessionToken: token });
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return totpErrorResponse(error);
  }
}
