import { auth, currentUser } from "@clerk/nextjs/server";
import { isPlatformAdminEmail } from "./is-platform-admin";
import { logAdminAccessAttempt } from "./audit";
import { NotFoundError } from "./errors";

export interface RequirePlatformAdminOptions {
  path?: string;
  method?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  request?: Request | null;
  audit?: boolean;
}

export interface AllowlistedPlatformAdmin {
  userId: string;
  email: string;
}

async function currentUserEmail(): Promise<string | null> {
  const user = await currentUser().catch(() => null);
  if (!user) return null;
  const primary = user.emailAddresses?.find((entry) => entry.id === user.primaryEmailAddressId)?.emailAddress;
  return primary ?? user.emailAddresses?.[0]?.emailAddress ?? null;
}

/**
 * Server-authoritative admin guard for Clerk-mode requests. Throws NotFoundError
 * (404) for unauthenticated and non-allowlisted users so the admin surface is
 * indistinguishable from a missing route. Never trusts platform_admin claims.
 */
export async function requirePlatformAdmin(options: RequirePlatformAdminOptions = {}): Promise<AllowlistedPlatformAdmin> {
  const auditEnabled = options.audit !== false;
  const auditBase = {
    ...(options.path !== undefined ? { path: options.path } : {}),
    ...(options.method !== undefined ? { method: options.method } : {}),
    ...(options.ip !== undefined ? { ip: options.ip } : {}),
    ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}),
    ...(options.request ? { request: options.request } : {}),
  };
  const { userId } = await auth();
  if (!userId) {
    if (auditEnabled) await logAdminAccessAttempt({ ...auditBase, outcome: "unauthenticated" });
    throw new NotFoundError();
  }
  const email = await currentUserEmail();
  if (!isPlatformAdminEmail(email)) {
    if (auditEnabled) await logAdminAccessAttempt({ ...auditBase, userId, email, outcome: "not_allowlisted" });
    throw new NotFoundError();
  }
  if (auditEnabled) await logAdminAccessAttempt({ ...auditBase, userId, email, outcome: "granted" });
  return { userId, email: email! };
}
