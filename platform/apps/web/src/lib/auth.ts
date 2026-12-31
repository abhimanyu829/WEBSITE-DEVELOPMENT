import { auth, currentUser } from "@clerk/nextjs/server";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { updateRequestContext } from "@getlayers/observability";
import { getStore, DEMO_ORG_ID, DEMO_USER_ID, isDemoModeAllowed } from "@getlayers/db";
import { env, isClerkEnvConfigured } from "@/lib/env";
import { AppError, isAppError, type AuthContext } from "@getlayers/shared";
import { NotFoundError, isPlatformAdminEmail, requirePlatformAdmin as requireAllowlistedPlatformAdmin } from "@getlayers/admin-access";
import { ADMIN_TOTP_COOKIE_NAME, isAdminTotpExemptPath, validateSession, type AdminTotpSession } from "@getlayers/admin-totp";
import { resolveSecurityPermissions } from "@/lib/security-permissions";

export function isClerkConfigured(): boolean {
  return isClerkEnvConfigured();
}

/**
 * Single auth entry point for every server component, route handler and
 * service. In production (Clerk configured) it verifies the Clerk session and
 * maps the active Clerk Organization to an internal workspace. In local demo
 * mode it returns the seeded workspace, and never runs when ALLOW_DEMO_MODE=false.
 */
export async function getAuthContext(): Promise<AuthContext> {
  const store = getStore();

  if (isClerkConfigured()) {
    const session = await auth();
    const clerkUserId = session.userId;
    if (!clerkUserId) throw new AppError("UNAUTHENTICATED", "Sign in to continue.", 401);
    const claims = (session.sessionClaims ?? {}) as Record<string, any>;
    const claimEmail = typeof claims.email === "string" && claims.email.trim()
      ? claims.email.trim()
      : typeof claims.primary_email === "string" && claims.primary_email.trim()
        ? claims.primary_email.trim()
        : null;
    const clerkUser = claimEmail ? null : await currentUser().catch(() => null);
    const clerkPrimaryEmail = clerkUser
      ? (clerkUser.emailAddresses?.find((entry) => entry.id === clerkUser.primaryEmailAddressId)?.emailAddress
        ?? clerkUser.emailAddresses?.[0]?.emailAddress
        ?? null)
      : null;
    const email: string = String(claimEmail ?? clerkPrimaryEmail ?? `${clerkUserId}@clerk.local`);
    const clerkFullName = clerkUser ? [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ").trim() : "";
    const displayName: string = String(
      claims.name
        ?? claims.full_name
        ?? ([claims.first_name, claims.last_name].filter(Boolean).join(" ") || clerkFullName || "Creator"),
    ).trim() || "Creator";
    const clerkOrgId: string = session.orgId ?? `personal:${clerkUserId}`;
    const orgName: string = session.orgId ? String(claims.org_name ?? claims.organization?.name ?? "My workspace") : `${displayName.split(" ")[0]}'s workspace`;
    const roleFromClerk = session.orgRole;
    // Unknown custom Clerk roles map to the least-privileged member role.
    const role: AuthContext["role"] = session.orgId ? (roleFromClerk === "org:admin" ? "admin" : "member") : "owner";

    const identity = await store.ensureIdentity({
      clerkUserId,
      email,
      displayName,
      avatarUrl: claims.image_url ?? clerkUser?.imageUrl ?? null,
      clerkOrgId,
      orgName,
      role,
    });
    const profile = await store.getProfile(identity.userId);
    const org = await store.requireOrg(identity.orgId);
    if (org.suspended_at) throw new AppError("WORKSPACE_QUARANTINED", "This workspace is suspended by a platform administrator.", 403);
    // Server-authoritative Secret Admin gate: only live allowlisted Clerk emails
    // are platform admins / elevated admins. DB flags and Clerk JWT claims are
    // intentionally ignored (stale claims cannot retain access after revocation).
    const isPlatformAdmin = isPlatformAdminEmail(email);
    const isElevatedAdmin = isPlatformAdmin && env.platformElevatedAdminEmails.includes(email.toLowerCase());
    // Allowlisted admins keep non-destructive access to the admin panel;
    // destructive actions strictly require separate elevated allowlist.
    const securityPermissions = isPlatformAdmin
      ? resolveSecurityPermissions({ isElevatedAdmin, isPlatformAdmin, email, claimPermissions: undefined, envSecurityAdminEmails: env.securityAdminEmails })
      : [];
    const globalSuspension = await store.getOne<Record<string, unknown>>("account_security_states", { user_id: identity.userId, status: "suspended" });
    const orgSuspension = await store.getOne<Record<string, unknown>>("account_security_states", { org_id: org.id, user_id: identity.userId, status: "suspended" });
    if (globalSuspension || orgSuspension) {
      throw new AppError("ACCOUNT_SUSPENDED", "This account is suspended pending administrator review.", 403);
    }
    updateRequestContext({ orgId: org.id, userId: identity.userId });
    return {
      userId: identity.userId,
      orgId: org.id,
      role,
      plan: org.plan,
      email,
      displayName: profile?.display_name ?? displayName,
      isPlatformAdmin,
      isElevatedAdmin,
      securityPermissions,
      isDemo: false,
    };
  }

  if (!isDemoModeAllowed()) {
    throw new AppError("UNAUTHENTICATED", "Authentication is not configured. Set Clerk keys to sign in.", 401);
  }
  const org = await store.getOrg(DEMO_ORG_ID);
  const profile = await store.getProfile(DEMO_USER_ID);
  if (!org || !profile) throw new AppError("INTERNAL_ERROR", "Local demo workspace is missing. Delete the local demo data file and retry.", 500);
  if (org.suspended_at) throw new AppError("WORKSPACE_QUARANTINED", "This workspace is suspended by a platform administrator.", 403);
  const demoState = await store.getOne<Record<string, unknown>>("account_security_states", { org_id: org.id, user_id: profile.id });
  if (demoState && demoState.status === "suspended") {
    throw new AppError("ACCOUNT_SUSPENDED", "This account is suspended pending administrator review.", 403);
  }
  updateRequestContext({ orgId: org.id, userId: profile.id });
  return {
    userId: profile.id,
    orgId: org.id,
    role: "owner",
    plan: org.plan,
    email: profile.email,
    displayName: profile.display_name ?? "Demo Creator",
    isPlatformAdmin: true,
    isElevatedAdmin: true,
    securityPermissions: resolveSecurityPermissions({ isElevatedAdmin: true, email: profile.email }),
    isDemo: true,
  };
}

export async function requireAuthContext(): Promise<AuthContext> {
  return getAuthContext();
}

/**
 * Server-side MFA/step-up check from the signed Clerk session claims. The
 * mfaVerified boolean sent by a browser is never trusted. Local demo mode has
 * no Clerk session and is allowed only when demo mode is explicitly active.
 */
export async function hasVerifiedServerMfa(): Promise<boolean> {
  if (!isClerkConfigured()) return env.isDemoMode;
  try {
    const session = await auth();
    if (!session.userId) return false;
    const claims = (session.sessionClaims ?? {}) as Record<string, unknown>;
    const amr = Array.isArray(claims.amr) ? claims.amr.map((entry) => String(entry).toLowerCase()) : [];
    return amr.some((factor) => ["mfa", "otp", "totp", "sms", "phone", "webauthn", "passkey"].includes(factor));
  } catch {
    return false;
  }
}

/**
 * Strict page/route authentication used by the dashboard, admin and studio
 * layouts and edge proxy. Unlike `getAuthContext`'s local demo fallback, this
 * NEVER creates an implicit demo session: the user must have a real Clerk
 * session (Google/GitHub OAuth or email/password via Clerk).
 */
export async function requireStrictAuthContext(): Promise<AuthContext> {
  if (!isClerkConfigured()) {
    throw new AppError("UNAUTHENTICATED", "Sign in with Google or GitHub is required. Configure Clerk keys to enable authentication.", 401);
  }
  return getAuthContext();
}

export async function requirePlatformAdmin(): Promise<AuthContext> {
  if (isClerkConfigured()) {
    let requestHeaders: Awaited<ReturnType<typeof headers>> | null = null;
    try {
      requestHeaders = await headers();
    } catch {
      requestHeaders = null;
    }
    const path = requestHeaders?.get("x-request-path") ?? undefined;
    const method = requestHeaders?.get("x-request-method") ?? undefined;
    const forwardedFor = requestHeaders?.get("x-forwarded-for") ?? undefined;
    const ip = forwardedFor ? forwardedFor.split(",")[0]?.trim() : undefined;
    const userAgent = requestHeaders?.get("user-agent") ?? undefined;
    try {
      await requireAllowlistedPlatformAdmin({
        ...(path ? { path } : {}),
        ...(method ? { method } : {}),
        ...(ip ? { ip } : {}),
        ...(userAgent ? { userAgent } : {}),
      });
    } catch (error) {
      if (error instanceof NotFoundError) throw new AppError("NOT_FOUND", "Not found.", 404);
      throw error;
    }
    const ctx = await getAuthContext();
    if (!ctx.isPlatformAdmin || !isPlatformAdminEmail(ctx.email)) throw new AppError("NOT_FOUND", "Not found.", 404);
    return ctx;
  }
  const ctx = await getAuthContext().catch((error: unknown) => {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") throw new AppError("NOT_FOUND", "Not found.", 404);
    throw error;
  });
  if (!ctx.isPlatformAdmin) throw new AppError("NOT_FOUND", "Not found.", 404);
  return ctx;
}

/** Server-page variant of requirePlatformAdmin(): denied access renders the standard 404 page. */
export async function requirePlatformAdminPage(): Promise<AuthContext> {
  try {
    return await requirePlatformAdmin();
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") notFound();
    throw error;
  }
}

export { isAdminTotpExemptPath };

/** Returns the validated admin TOTP session from the HttpOnly cookie, or null. Never throws. */
export async function getAdminTotpSession(): Promise<AdminTotpSession | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(ADMIN_TOTP_COOKIE_NAME)?.value;
    if (!token) return null;
    return await validateSession(token);
  } catch {
    return null;
  }
}

/**
 * Defense-in-depth TOTP guard for admin layouts and API handlers. Missing,
 * expired or revoked sessions throw a 404 (never 401/403), preserving Phase
 * 44's "do not reveal the admin surface" invariant.
 */
export async function requireAdminTotpSession(): Promise<AdminTotpSession> {
  const session = await getAdminTotpSession();
  if (!session) throw new AppError("NOT_FOUND", "Not found.", 404);
  return session;
}

/** True when the current request path is one of the pre-TOTP admin pages. */
export async function isCurrentRequestTotpExempt(): Promise<boolean> {
  try {
    const requestHeaders = await headers();
    const rawPath = requestHeaders.get("x-request-path") ?? "";
    const pathname = rawPath.split("?")[0] ?? rawPath;
    return pathname ? isAdminTotpExemptPath(pathname) : false;
  } catch {
    return false;
  }
}

/**
 * Elevated admin permission is required for destructive or high-risk control
 * plane actions (revoking access, suspending deployments, reversing credits or
 * coupon redemptions, impersonation, setting plan overrides). In local demo
 * mode the demo admin is elevated; in production at least one email must be
 * listed in PLATFORM_ELEVATED_ADMIN_EMAILS or the Clerk claim must carry
 * platform_admin_elevated=true. Fails closed otherwise.
 */
export async function requireElevatedAdmin(): Promise<AuthContext> {
  const ctx = await requirePlatformAdmin();
  if (!ctx.isElevatedAdmin) {
    throw new AppError("FORBIDDEN", "Elevated platform admin permission is required for this action.", 403, { code: "ELEVATED_ADMIN_REQUIRED" });
  }
  return ctx;
}
