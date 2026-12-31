import { getStore, type BaseStore } from "@getlayers/db";
import { recordEvent } from "../audit/record-event";
import { TotpError } from "../errors";
import { revokeAllSessionsForEnrollment } from "../session/revoke-session";
import type { AdminTotpEnrollmentRow } from "../types";
import { getActiveEnrollment, getEnrollmentById } from "./get-active-enrollment";

export interface RevokeEnrollmentOptions {
  store?: BaseStore;
  now?: Date;
}

/** Revokes an enrollment and all of its active sessions. */
export async function revokeEnrollment(enrollmentId: string, reason: string, opts: RevokeEnrollmentOptions = {}): Promise<AdminTotpEnrollmentRow> {
  const store = opts.store ?? getStore();
  const now = opts.now ?? new Date();
  const enrollment = await getEnrollmentById(enrollmentId, { store });
  if (!enrollment) throw new TotpError("NO_ENROLLMENT", "No enrollment found.");
  if (enrollment.revoked_at) return enrollment;
  const nowIso = now.toISOString();
  const updated = await store.updateRows(
    "admin_totp_enrollments",
    { id: enrollmentId },
    { is_active: false, revoked_at: nowIso, revoked_reason: reason, updated_at: nowIso },
  );
  await revokeAllSessionsForEnrollment(enrollmentId, reason, { store, now });
  await recordEvent(
    { enrollmentId, email: enrollment.email, eventType: "enrollment_revoked", reason },
    { store, now },
  );
  return (updated[0] as AdminTotpEnrollmentRow | undefined) ?? enrollment;
}

/** Cancels a pending (unverified) enrollment during setup. */
export async function cancelEnrollment(enrollmentId: string, email: string, opts: RevokeEnrollmentOptions = {}): Promise<void> {
  const store = opts.store ?? getStore();
  const enrollment = await getEnrollmentById(enrollmentId, { store });
  if (!enrollment || enrollment.email.toLowerCase() !== email.toLowerCase() || enrollment.is_active) {
    throw new TotpError("NO_ENROLLMENT", "No pending setup found.");
  }
  if (enrollment.revoked_at) return;
  const now = opts.now ?? new Date();
  await store.updateRows(
    "admin_totp_enrollments",
    { id: enrollmentId },
    { revoked_at: now.toISOString(), revoked_reason: "setup_cancelled", updated_at: now.toISOString() },
  );
  await recordEvent(
    { enrollmentId, email: enrollment.email, eventType: "enrollment_revoked", reason: "setup_cancelled" },
    { store, now },
  );
}

export async function getCurrentEnrollment(email: string, opts: RevokeEnrollmentOptions = {}): Promise<AdminTotpEnrollmentRow | null> {
  return getActiveEnrollment(email, opts.store ? { store: opts.store } : {});
}
