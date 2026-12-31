import { getStore, type BaseStore } from "@getlayers/db";
import { getAdminTotpConfigPresence } from "../config";
import { getActiveEnrollment } from "../enrollment/get-active-enrollment";
import { validateSession } from "../session/validate-session";
import type { AdminTotpStatus } from "../types";

export interface GetStatusOptions {
  store?: BaseStore;
  sessionToken?: string | null;
  now?: Date;
}

/** Returns non-secret TOTP status for the signed-in admin (never includes secrets or codes). */
export async function getAdminTotpStatus(email: string | null | undefined, opts: GetStatusOptions = {}): Promise<AdminTotpStatus> {
  const store = opts.store ?? getStore();
  const normalizedEmail = email?.trim().toLowerCase() ?? "";
  const enrollment = normalizedEmail ? await getActiveEnrollment(normalizedEmail, { store }) : await getActiveEnrollment(null, { store });
  let activeSessionExpiresAt: string | null = null;
  if (opts.sessionToken && enrollment && enrollment.email.toLowerCase() === normalizedEmail) {
    const session = await validateSession(opts.sessionToken, {
      store,
      ...(opts.now ? { now: opts.now } : {}),
      touch: false,
    });
    if (session && session.enrollmentId === enrollment.id) {
      activeSessionExpiresAt = session.absoluteExpiresAt.toISOString();
    }
  }
  const presence = getAdminTotpConfigPresence();
  return {
    hasEnrollment: Boolean(enrollment),
    enrollmentEmail: enrollment?.email ?? null,
    enrollmentForCurrentUser: Boolean(enrollment && enrollment.email.toLowerCase() === normalizedEmail),
    isActive: Boolean(enrollment?.is_active),
    deviceRegisteredAt: enrollment?.device_registered_at ?? null,
    recoveryCodesRemaining: enrollment?.recovery_codes_remaining ?? 0,
    activeSessionExpiresAt,
    encryptionKeyConfigured: presence.encryptionKeyConfigured,
  };
}
