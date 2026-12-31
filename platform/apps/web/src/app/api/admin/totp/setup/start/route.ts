import { NextResponse } from "next/server";
import { startEnrollment } from "@getlayers/admin-totp";
import { requirePlatformAdmin } from "@/lib/auth";
import { totpErrorResponse } from "@/lib/admin-totp-http";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const auth = await requirePlatformAdmin();
    const result = await startEnrollment({
      email: auth.email,
      clerkUserId: auth.userId,
    });
    return NextResponse.json(
      {
        enrollmentId: result.enrollmentId,
        secret: result.secret,
        uri: result.uri,
        qrDataUrl: result.qrDataUrl,
        recoveryCodes: result.recoveryCodes,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return totpErrorResponse(error);
  }
}
