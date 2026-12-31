import { getStore, type BaseStore } from "@getlayers/db";
import { recordEvent } from "../audit/record-event";
import { getAdminTotpConfig } from "../config";
import { decryptSecret, enrollmentAad } from "../crypto/encrypt-secret";
import { isValidFingerprint, normalizeFingerprint, verifyFingerprint } from "../device/verify-fingerprint";
import { TotpError } from "../errors";
import { getActiveEnrollment } from "../enrollment/get-active-enrollment";
import { checkRateLimit } from "../rate-limit/check-rate-limit";
import { recordAttempt } from "../rate-limit/record-attempt";
import { createSession, type CreateSessionResult } from "../session/create-session";
import { verifyCode } from "../totp/verify-code";
import { isCodeReplayed } from "../totp/used-code-cache";

export interface VerifyChallengeInput {
  email: string;
  code: string;
  deviceFingerprint: string;
  userAgent?: string | null;
  ip?: string | null;
  store?: BaseStore;
  now?: Date;
}

export interface VerifyChallengeResult {
  ok: true;
  rawToken: string;
  expiresAt: Date;
  session: CreateSessionResult;
}

const GENERIC_VERIFY_ERROR = "Verification failed. Please check your authenticator app and try again.";

/**
 * Full TOTP verification step: rate limit, active enrollment, device binding,
 * decryption, code validation, replay cache, session issuance and audit.
 * All failure paths return the same generic error message.
 */
export async function verifyTotpChallenge(input: VerifyChallengeInput): Promise<VerifyChallengeResult> {
  const store = input.store ?? getStore();
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  const ip = input.ip ?? null;
  const userAgent = input.userAgent ?? null;
  const config = getAdminTotpConfig();

  const limit = await checkRateLimit("verify", email, ip, { store, now });
  if (!limit.allowed) {
    const isLockout = limit.reason === "lockout";
    await recordEvent(
      {
        email,
        eventType: isLockout ? "verify_locked_out" : "verify_rate_limited",
        reason: limit.reason ?? "rate_limited",
        ipAddress: ip,
        userAgent,
      },
      { store, now },
    );
    throw new TotpError(isLockout ? "LOCKED_OUT" : "RATE_LIMITED", "Too many attempts. Please try again later.", {
      ...(limit.retryAfterSeconds !== undefined ? { retryAfterSeconds: limit.retryAfterSeconds } : {}),
    });
  }

  const enrollment = await getActiveEnrollment(email, { store });
  if (!enrollment) {
    await recordAttempt("verify", email, ip, false, { store, now });
    await recordEvent({ email, eventType: "verify_failed_code", reason: "no_active_enrollment", ipAddress: ip, userAgent }, { store, now });
    throw new TotpError("NO_ENROLLMENT", GENERIC_VERIFY_ERROR);
  }

  const fail = async (
    eventType: "verify_failed_code" | "verify_failed_device" | "verify_failed_replay",
    reason: string,
  ): Promise<never> => {
    await recordAttempt("verify", email, ip, false, { store, now });
    await recordEvent(
      {
        enrollmentId: enrollment.id,
        email,
        eventType,
        reason,
        ipAddress: ip,
        userAgent,
        deviceFingerprintHash: isValidFingerprint(input.deviceFingerprint) ? normalizeFingerprint(input.deviceFingerprint) : null,
      },
      { store, now },
    );
    throw new TotpError(eventType === "verify_failed_device" ? "INVALID_DEVICE" : eventType === "verify_failed_replay" ? "CODE_REPLAYED" : "INVALID_CODE", GENERIC_VERIFY_ERROR);
  };

  if (!isValidFingerprint(input.deviceFingerprint)) return fail("verify_failed_device", "invalid_device_fingerprint");
  const fingerprint = normalizeFingerprint(input.deviceFingerprint);
  if (!enrollment.device_fingerprint_hash || !verifyFingerprint(fingerprint, enrollment.device_fingerprint_hash)) {
    return fail("verify_failed_device", "device_fingerprint_mismatch");
  }

  let secret: string;
  try {
    secret = decryptSecret(
      {
        ciphertext: enrollment.totp_secret_ciphertext,
        nonce: enrollment.totp_secret_nonce,
        keyId: enrollment.totp_secret_key_id,
        algorithm: "aes-256-gcm",
      },
      enrollmentAad(email, enrollment.id),
    );
  } catch {
    return fail("verify_failed_code", "decryption_failed");
  }

  let valid = false;
  try {
    valid = verifyCode(secret, input.code, { window: config.window, period: config.period, digits: config.digits });
  } catch {
    valid = false;
  }
  if (!valid) return fail("verify_failed_code", "invalid_code");

  if (await isCodeReplayed(enrollment.id, input.code, { store, now })) {
    await recordEvent(
      { enrollmentId: enrollment.id, email, eventType: "used_code_replay_blocked", reason: "verify_code_replayed", ipAddress: ip, userAgent },
      { store, now },
    );
    return fail("verify_failed_replay", "code_replayed");
  }

  await recordAttempt("verify", email, ip, true, { store, now });
  await recordEvent(
    { enrollmentId: enrollment.id, email, eventType: "verify_success", ipAddress: ip, userAgent, deviceFingerprintHash: fingerprint },
    { store, now },
  );
  const session = await createSession(enrollment.id, email, fingerprint, ip, userAgent, { store, now });
  return { ok: true, rawToken: session.rawToken, expiresAt: session.expiresAt, session };
}
