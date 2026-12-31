import { NextResponse } from "next/server";
import { z } from "zod";
import { cancelEnrollment } from "@getlayers/admin-totp";
import { requirePlatformAdmin } from "@/lib/auth";
import { totpErrorResponse } from "@/lib/admin-totp-http";

export const dynamic = "force-dynamic";

const schema = z.object({ enrollmentId: z.string().trim().min(1).max(128) });

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    const raw = await request.json().catch(() => null);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: "Setup failed. Please restart setup." }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    await cancelEnrollment(parsed.data.enrollmentId, auth.email);
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return totpErrorResponse(error);
  }
}
