import { getStore, type BaseStore } from "@getlayers/db";
import { recordEvent } from "../audit/record-event";
import { sha256Hex } from "../crypto/hash-token";
import { generateRecoveryCodes, hashRecoveryCode, verifyRecoveryCode } from "../crypto/recovery-codes";
import { isValidFingerprint, normalizeFingerprint } from "../device/verify-fingerprint";
import { TotpError } from "../errors";
import { getActiveEnrollment } from "../enrollment/get-active-enrollment";
import { checkRateLimit } from "../rate-limit/check-rate-limit";
import { recordAttempt } from "../rate-limit/record-attempt";
import { createSession, type CreateSessionResult } from "../session/create-session";
import { revokeAllSessionsForEnrollment } from "../session/revoke-session";

export interface ConsumeRecoveryCodeInput {
  email: string;
  code: string;
  newDeviceFingerprint: string;
  userAgent?: string | null;
  ip?: string | null;
  store?: BaseStore;
  now?: Date;
}

export interface ConsumeRecoveryCodeResult {
  ok: true;
  rawToken: string;
  expiresAt: Date;
  session: CreateSessionResult;
  newRecoveryCodes?: string[];
}

const RECOVERY_FAILED_MESSAGE = "Recovery code invalid. Please check the code and try again.";

/**
 * Verifies and consumes a one-time recovery code, re-binds the single device
 * binding to the new device, invalidates all old sessions, and creates a new
 * session. If fewer than 3 codes remain, regenerates 10 new codes and returns
 * them once in the response.
 */
export async function consumeRecoveryCode(input: ConsumeRecoveryCodeInput): Promise<ConsumeRecoveryCodeResult> {
  const store = input.store ?? getStore();
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  const ip = input.ip ?? null;
  const userAgent = input.userAgent ?? null;

  const limit = await checkRateLimit("recovery", email, ip, { store, now });
  if (!limit.allowed) {
    await recordEvent(
      { email, eventType: "verify_rate_limited", reason: limit.reason ?? "recovery_limit", ipAddress: ip, userAgent },
      { store, now },
    );
    throw new TotpError("RATE_LIMITED", "Too many attempts. Please try again later.", {
      ...(limit.retryAfterSeconds !== undefined ? { retryAfterSeconds: limit.retryAfterSeconds } : {}),
    });
  }

  await recordEvent({ email, eventType: "recovery_attempted", ipAddress: ip, userAgent }, { store, now });

  const fail = async (reason: string, code: "RECOVERY_CODE_INVALID" | "INVALID_DEVICE" | "RECOVERY_CODES_EXHAUSTED"): Promise<never> => {
    await recordAttempt("recovery", email, ip, false, { store, now });
    await recordEvent({ email, eventType: "recovery_failed", reason, ipAddress: ip, userAgent }, { store, now });
    throw new TotpError(code, RECOVERY_FAILED_MESSAGE);
  };

  if (!isValidFingerprint(input.newDeviceFingerprint)) return fail("invalid_device_fingerprint", "INVALID_DEVICE");
  const fingerprint = normalizeFingerprint(input.newDeviceFingerprint);

  const enrollment = await getActiveEnrollment(email, { store });
  if (!enrollment) return fail("no_active_enrollment", "RECOVERY_CODE_INVALID");

  const hashes = Array.isArray(enrollment.recovery_codes_hashes) ? enrollment.recovery_codes_hashes : [];
  if (hashes.length === 0) return fail("recovery_codes_exhausted", "RECOVERY_CODES_EXHAUSTED");

  let matchedIndex = -1;
  for (let i = 0; i < hashes.length; i += 1) {
    if (verifyRecoveryCode(input.code, hashes[i] ?? "")) {
      matchedIndex = i;
      break;
    }
  }
  if (matchedIndex < 0) return fail("invalid_recovery_code", "RECOVERY_CODE_INVALID");

  const remainingHashes = hashes.filter((_, index) => index !== matchedIndex);
  let nextHashes = remainingHashes;
  let newRecoveryCodes: string[] | undefined;
  if (remainingHashes.length < 3) {
    newRecoveryCodes = generateRecoveryCodes(10);
    nextHashes = newRecoveryCodes.map((code) => hashRecoveryCode(code));
  }

  const nowIso = now.toISOString();
  const updated = await store.updateRows(
    "admin_totp_enrollments",
    { id: enrollment.id, is_active: true, revoked_at: null },
    {
      device_fingerprint_hash: fingerprint,
      device_user_agent_hash: sha256Hex(userAgent ?? ""),
      device_registered_at: nowIso,
      device_registered_ip: ip,
      verified_at: nowIso,
      recovery_codes_hashes: nextHashes,
      recovery_codes_remaining: nextHashes.length,
      recovery_last_used_at: nowIso,
      updated_at: nowIso,
    },
  );
  if (updated.length === 0) return fail("enrollment_update_failed", "RECOVERY_CODE_INVALID");

  // Old device loses access immediately: every previous session is revoked.
  await revokeAllSessionsForEnrollment(enrollment.id, "recovery_re_registered", { store, now });

  await recordAttempt("recovery", email, ip, true, { store, now });
  await recordEvent(
    {
      enrollmentId: enrollment.id,
      email,
      eventType: "device_re_registered",
      ipAddress: ip,
      userAgent,
      deviceFingerprintHash: fingerprint,
      metadata: { recovery_codes_remaining: nextHashes.length, regenerated: Boolean(newRecoveryCodes) },
    },
    { store, now },
  );
  await recordEvent(
    {
      enrollmentId: enrollment.id,
      email,
      eventType: "recovery_success",
      ipAddress: ip,
      userAgent,
      deviceFingerprintHash: fingerprint,
      metadata: { recovery_codes_remaining: nextHashes.length },
    },
    { store, now },
  );

  const session = await createSession(enrollment.id, email, fingerprint, ip, userAgent, { store, now });
  return {
    ok: true,
    rawToken: session.rawToken,
    expiresAt: session.expiresAt,
    session,
    ...(newRecoveryCodes ? { newRecoveryCodes } : {}),
  };
}
