import { clerkClient, clerkMiddleware } from "@clerk/nextjs/server";
import { NextRequest, NextResponse, type NextFetchEvent } from "next/server";
import { isPlatformAdminEmail, logAdminAccessAttempt } from "@getlayers/admin-access";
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
      }
      // Strict authentication gate: dashboard, admin, studio, projects and onboarding
      // are never reachable without a real Clerk session (Google/GitHub OAuth or email).
      if (isProtectedAuthPath(pathname)) {
        const { userId } = await auth();
        if (!userId) return redirectToSignIn(request);
      }
      return NextResponse.next();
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
