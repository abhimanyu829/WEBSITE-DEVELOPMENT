import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { enforceRateLimit } from "@/lib/rate-limit";
import { logEvent } from "@/lib/logger";
import { recordReferralClick } from "@/features/referrals/referrals";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ code: string }> };

/**
 * Public referral entry point. Records a hashed click event (never stores raw
 * IP/UA in the clear), sets a first-party referral cookie and redirects to the
 * marketing site with the referral code preserved.
 */
export async function GET(request: Request, ctx: Ctx) {
  const { code } = await ctx.params;
  const normalized = String(code ?? "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 32);
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const userAgent = request.headers.get("user-agent");
  try {
    await enforceRateLimit(`referral:click:${ip ?? "unknown"}`, 60, 60_000);
    if (normalized) {
      await recordReferralClick({ code: normalized, ip, userAgent, metadata: { referer: request.headers.get("referer") ?? null } });
    }
  } catch (error) {
    logEvent("warn", "referral.click_record_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  const target = new URL("/", env.appUrl);
  if (normalized) target.searchParams.set("ref", normalized);
  const response = NextResponse.redirect(target, 302);
  if (normalized) {
    response.cookies.set("gl_ref", normalized, {
      httpOnly: true,
      sameSite: "lax",
      secure: env.appUrl.startsWith("https://"),
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
  }
  return response;
}
