import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyTotpChallenge } from "@getlayers/admin-totp";
import { requirePlatformAdmin } from "@/lib/auth";
import { clientIp, clientUserAgent, setTotpCookie, totpErrorResponse } from "@/lib/admin-totp-http";

export const dynamic = "force-dynamic";

const schema = z.object({
  code: z.string().regex(/^\d{6}$/),
  deviceFingerprint: z.string().regex(/^[0-9a-fA-F]{64}$/),
});

const GENERIC_FAILURE = "Verification failed. Please check your authenticator app and try again.";

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return NextResponse.json({ ok: false, error: GENERIC_FAILURE }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: GENERIC_FAILURE }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const result = await verifyTotpChallenge({
      email: auth.email,
      code: parsed.data.code,
      deviceFingerprint: parsed.data.deviceFingerprint,
      ip: clientIp(request),
      userAgent: clientUserAgent(request),
    });
    const response = NextResponse.json(
      { ok: true, expiresAt: result.expiresAt.toISOString(), redirectTo: "/admin" },
      { headers: { "Cache-Control": "no-store" } },
    );
    return setTotpCookie(response, result.rawToken, result.session.absoluteExpiresAt);
  } catch (error) {
    return totpErrorResponse(error);
  }
}
