import { NextResponse } from "next/server";
import { recordEvent } from "@getlayers/admin-totp";
import { AppError } from "@getlayers/shared";
import { requireAdminTotpSession, requirePlatformAdmin } from "@/lib/auth";
import { clientIp, clientUserAgent, totpErrorResponse } from "@/lib/admin-totp-http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    const session = await requireAdminTotpSession();
    if (session.email.toLowerCase() !== auth.email.toLowerCase()) {
      throw new AppError("NOT_FOUND", "Not found.", 404);
    }
    await recordEvent({
      enrollmentId: session.enrollmentId,
      email: session.email,
      eventType: "session_refreshed",
      reason: "explicit_refresh",
      ipAddress: clientIp(request),
      userAgent: clientUserAgent(request),
      deviceFingerprintHash: session.deviceFingerprintHash,
    });
    return NextResponse.json(
      { ok: true, expiresAt: session.expiresAt.toISOString(), absoluteExpiresAt: session.absoluteExpiresAt.toISOString() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return totpErrorResponse(error);
  }
}
