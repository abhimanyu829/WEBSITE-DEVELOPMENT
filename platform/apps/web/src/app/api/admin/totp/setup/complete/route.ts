import { NextResponse } from "next/server";
import { z } from "zod";
import { completeEnrollment } from "@getlayers/admin-totp";
import { requirePlatformAdmin } from "@/lib/auth";
import { clientIp, clientUserAgent, setTotpCookie, totpErrorResponse } from "@/lib/admin-totp-http";

export const dynamic = "force-dynamic";

const schema = z.object({
  enrollmentId: z.string().trim().min(1).max(128),
  code: z.string().regex(/^\d{6}$/),
  deviceFingerprint: z.string().regex(/^[0-9a-fA-F]{64}$/),
  userAgent: z.string().max(1024).optional(),
});

const GENERIC_FAILURE = "Setup failed. Please restart setup.";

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
    const result = await completeEnrollment({
      enrollmentId: parsed.data.enrollmentId,
      email: auth.email,
      code: parsed.data.code,
      deviceFingerprint: parsed.data.deviceFingerprint,
      userAgent: parsed.data.userAgent ?? clientUserAgent(request),
      ip: clientIp(request),
    });
    const response = NextResponse.json(
      { ok: true, expiresAt: result.session.expiresAt.toISOString(), redirectTo: "/admin" },
      { headers: { "Cache-Control": "no-store" } },
    );
    return setTotpCookie(response, result.rawToken, result.session.absoluteExpiresAt);
  } catch (error) {
    return totpErrorResponse(error);
  }
}
