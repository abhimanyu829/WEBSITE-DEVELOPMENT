import { clerkClient, clerkMiddleware } from "@clerk/nextjs/server";
import { NextRequest, NextResponse, type NextFetchEvent } from "next/server";
import { isPlatformAdminEmail, logAdminAccessAttempt } from "@getlayers/admin-access";
import {
  ADMIN_TOTP_COOKIE_NAME,
  isAdminTotpExemptPath,
  recordEvent,
  revokeSession,
  validateSession,
  verifyFingerprint,
} from "@getlayers/admin-totp";
import { env } from "@/lib/env";
import { isProtectedAuthPath } from "@/lib/safe-redirect";

const clerkEnabled = Boolean(env.clerkPublishableKey && env.clerkSecretKey);

function isAdminSurfacePath(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/api/admin" ||
    pathname.startsWith("/api/admin/")
  );
}

async function currentUserEmail(userId: string): Promise<string | null> {
  const client = await clerkClient();
  const user = await client.users.getUser(userId).catch(() => null);
  if (!user) return null;
  const primary = user.emailAddresses?.find((entry) => entry.id === user.primaryEmailAddressId)?.emailAddress;
  return primary ?? user.emailAddresses?.[0]?.emailAddress ?? null;
}

function adminNotFound(request: NextRequest): NextResponse {
  // Rewrite (never redirect) to the standard 404 pipeline so non-allowlisted
  // callers cannot distinguish /admin from a route that does not exist.
  return NextResponse.rewrite(new URL("/404", request.url));
}

function redirectToSignIn(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  const next = `${url.pathname}${url.search}`;
  url.pathname = "/sign-in";
  url.search = "";
  url.searchParams.set("redirect_url", next);
  return NextResponse.redirect(url);
}

function isAdminApiSurface(pathname: string): boolean {
  return pathname === "/api/admin" || pathname.startsWith("/api/admin/");
}

function adminTotpDenied(request: NextRequest): NextResponse {
  if (isAdminApiSurface(request.nextUrl.pathname)) return adminNotFound(request);
  const url = request.nextUrl.clone();
  url.pathname = "/admin/verify-totp";
  url.search = "";
  return NextResponse.redirect(url);
}

/**
 * Additive TOTP gate. Runs only AFTER the Phase 44 allowlist check has passed,
 * so non-allowlisted callers still receive the standard 404 and never learn
 * about TOTP. Exempt paths (verify, setup, recovery and their APIs) handle
 * their own authentication in the route/page.
 */
async function adminTotpMiddleware(request: NextRequest, email: string): Promise<NextResponse | null> {
  const pathname = request.nextUrl.pathname;
  if (isAdminTotpExemptPath(pathname)) return null;
  if (!isAdminSurfacePath(pathname)) return null;

  const isApi = isAdminApiSurface(pathname);
  const rawToken = request.cookies.get(ADMIN_TOTP_COOKIE_NAME)?.value;
  if (!rawToken) {
    return adminTotpDenied(request);
  }

  const session = await validateSession(rawToken);
  if (!session || session.email.toLowerCase() !== email.toLowerCase()) {
    await recordEvent({
      email,
      eventType: "session_invalid_attempt",
      reason: session ? "session_email_mismatch" : "session_invalid_or_expired",
      ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
      userAgent: request.headers.get("user-agent"),
    });
    return adminTotpDenied(request);
  }

  const clientFingerprint = request.headers.get("x-device-fingerprint");
  if (clientFingerprint && !verifyFingerprint(clientFingerprint, session.deviceFingerprintHash)) {
    await recordEvent({
      enrollmentId: session.enrollmentId,
      email: session.email,
      eventType: "session_invalid_attempt",
      reason: "fingerprint_mismatch_on_session",
      deviceFingerprintHash: clientFingerprint,
    });
    await revokeSession(session.id, "fingerprint_mismatch");
    return adminTotpDenied(request);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-admin-totp-session-id", session.id);
  requestHeaders.set("x-admin-totp-email", session.email);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

const clerkHandler = clerkEnabled
  ? clerkMiddleware(async (auth, request) => {
      const pathname = request.nextUrl.pathname;
      const method = request.method;
      if (isAdminSurfacePath(pathname)) {
        const { userId } = await auth();
        if (!userId) {
          await logAdminAccessAttempt({ path: pathname, method, request, outcome: "unauthenticated" });
          return adminNotFound(request);
        }
        const email = await currentUserEmail(userId);
        if (!isPlatformAdminEmail(email)) {
          await logAdminAccessAttempt({ path: pathname, method, request, userId, email, outcome: "middleware_denied" });
          return adminNotFound(request);
        }
        // Phase 44 allowlist passed: now enforce the additive TOTP gate.
        const totpResponse = await adminTotpMiddleware(request, email!);
        if (totpResponse) return totpResponse;
      }
      // Strict authentication gate: dashboard, admin, studio, projects and onboarding
      // are never reachable without a real Clerk session (Google/GitHub OAuth or email).
      if (isProtectedAuthPath(pathname)) {
        const { userId } = await auth();
        if (!userId) return redirectToSignIn(request);
      }
      return NextResponse.next({ request: { headers: new Headers(request.headers) } });
    })
  : null;

/**
 * Edge proxy (Next.js 16 middleware). It does three jobs:
 *  1. Strict authentication gate for protected app routes (Clerk session required).
 *  2. Clerk session middleware when Clerk keys are configured.
 *  3. Correlation ID injection: every request carries x-request-id into the
 *     route handler and returns the same id on the response.
 * No business logic or database access belongs here.
 */
export default async function proxy(request: NextRequest, event: NextFetchEvent): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);
  requestHeaders.set("x-request-path", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  requestHeaders.set("x-request-method", request.method);
  const forwardedRequest = new NextRequest(request, { headers: requestHeaders });

  // Gate 2 internal S2S control-plane routes self-authenticate with protocol
  // version + timestamp + HMAC over the raw body. They must never depend on a
  // Clerk browser session; every route handler fails closed on HMAC failure.
  if (request.nextUrl.pathname.startsWith("/api/internal/gate2/")) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // No Clerk configured => no OAuth session is possible => protected routes always fail closed.
  // Admin surfaces always render 404 (never a redirect) so their existence is not revealed.
  if (!clerkEnabled && isAdminSurfacePath(request.nextUrl.pathname)) {
    const denied = adminNotFound(forwardedRequest);
    denied.headers.set("x-request-id", requestId);
    await logAdminAccessAttempt({ path: request.nextUrl.pathname, method: request.method, request: forwardedRequest, outcome: "unauthenticated" });
    return denied;
  }
  if (!clerkEnabled && isProtectedAuthPath(request.nextUrl.pathname)) {
    const redirect = redirectToSignIn(forwardedRequest);
    redirect.headers.set("x-request-id", requestId);
    return redirect;
  }
  if (
    !clerkEnabled &&
    !env.isDemoMode &&
    request.nextUrl.pathname.startsWith("/api/") &&
    request.nextUrl.pathname !== "/api/health" &&
    request.nextUrl.pathname !== "/api/auth/whoami" &&
    !request.nextUrl.pathname.startsWith("/api/webhooks/") &&
    !request.nextUrl.pathname.startsWith("/api/cron/")
  ) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Authentication is not configured." } },
      { status: 401, headers: { "x-request-id": requestId } },
    );
  }

  let response: Response | undefined;
  if (clerkHandler) {
    const result = await clerkHandler(forwardedRequest, event);
    if (result) response = result;
  }
  const finalResponse: Response = response ?? NextResponse.next({ request: { headers: requestHeaders } });
  finalResponse.headers.set("x-request-id", requestId);
  return finalResponse;
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
