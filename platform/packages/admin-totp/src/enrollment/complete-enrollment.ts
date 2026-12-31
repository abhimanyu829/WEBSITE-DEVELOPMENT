import { getStore, type BaseStore } from "@getlayers/db";
import { getAdminTotpConfig } from "../config";
import { sha256Hex } from "../crypto/hash-token";
import { enrollmentAad, decryptSecret } from "../crypto/encrypt-secret";
import { isValidFingerprint, normalizeFingerprint } from "../device/verify-fingerprint";
import { recordEvent } from "../audit/record-event";
import { TotpError } from "../errors";
import { checkRateLimit } from "../rate-limit/check-rate-limit";
import { recordAttempt } from "../rate-limit/record-attempt";
import { createSession, type CreateSessionResult } from "../session/create-session";
import { verifyCode } from "../totp/verify-code";
import { isCodeReplayed } from "../totp/used-code-cache";
import type { AdminTotpEnrollmentRow } from "../types";
import { getEnrollmentById } from "./get-active-enrollment";

export interface CompleteEnrollmentInput {
  enrollmentId: string;
  email: string;
  code: string;
  deviceFingerprint: string;
  userAgent?: string | null;
  ip?: string | null;
  store?: BaseStore;
  now?: Date;
}

export interface CompleteEnrollmentResult {
  enrollment: AdminTotpEnrollmentRow;
  rawToken: string;
  session: CreateSessionResult;
}

/** Verifies the first TOTP code, activates the enrollment and binds the device. */
export async function completeEnrollment(input: CompleteEnrollmentInput): Promise<CompleteEnrollmentResult> {
  const store = input.store ?? getStore();
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  const config = getAdminTotpConfig();

  const enrollment = await getEnrollmentById(input.enrollmentId, { store });
  if (!enrollment || enrollment.revoked_at || enrollment.email.toLowerCase() !== email) {
    throw new TotpError("NO_ENROLLMENT", "Setup session is invalid.");
  }
  if (enrollment.is_active) throw new TotpError("ALREADY_ENROLLED", "TOTP is already enrolled.");

  const limit = await checkRateLimit("setup", email, input.ip ?? null, { store, now });
  if (!limit.allowed) {
    await recordEvent(
      { enrollmentId: enrollment.id, email, eventType: "setup_failed", reason: "rate_limited", ipAddress: input.ip ?? null },
      { store, now },
    );
    throw new TotpError("RATE_LIMITED", "Too many attempts. Please try again later.", {
      ...(limit.retryAfterSeconds !== undefined ? { retryAfterSeconds: limit.retryAfterSeconds } : {}),
    });
  }

  const failSetup = async (reason: string, code: "INVALID_CODE" | "INVALID_DEVICE" | "CODE_REPLAYED" | "DECRYPTION_FAILED"): Promise<never> => {
    const attempts = Number(enrollment.setup_failed_attempts ?? 0) + 1;
    const revoke = attempts >= 3;
    const patch: Record<string, unknown> = {
      setup_failed_attempts: attempts,
      updated_at: now.toISOString(),
    };
    if (revoke) {
      patch.revoked_at = now.toISOString();
      patch.revoked_reason = "setup_failed_limit";
    }
    await store.updateRows("admin_totp_enrollments", { id: enrollment.id }, patch);
    await recordAttempt("setup", email, input.ip ?? null, false, { store, now });
    await recordEvent(
      { enrollmentId: enrollment.id, email, eventType: "setup_failed", reason, ipAddress: input.ip ?? null },
      { store, now },
    );
    if (revoke) {
      await recordEvent(
        { enrollmentId: enrollment.id, email, eventType: "enrollment_revoked", reason: "setup_failed_limit", ipAddress: input.ip ?? null },
        { store, now },
      );
    }
    throw new TotpError(code, "Setup failed. Please restart setup.");
  };

  if (!isValidFingerprint(input.deviceFingerprint)) {
    return failSetup("invalid_device_fingerprint", "INVALID_DEVICE");
  }
  const fingerprint = normalizeFingerprint(input.deviceFingerprint);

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
    return failSetup("decryption_failed", "DECRYPTION_FAILED");
  }

  let valid = false;
  try {
    valid = verifyCode(secret, input.code, { window: config.window, period: config.period, digits: config.digits });
  } catch {
    valid = false;
  }
  if (!valid) return failSetup("invalid_code", "INVALID_CODE");

  if (await isCodeReplayed(enrollment.id, input.code, { store, now })) {
    await recordEvent(
      { enrollmentId: enrollment.id, email, eventType: "used_code_replay_blocked", reason: "setup_code_replayed", ipAddress: input.ip ?? null },
      { store, now },
    );
    return failSetup("code_replayed", "CODE_REPLAYED");
  }

  const nowIso = now.toISOString();
  const updated = await store.updateRows(
    "admin_totp_enrollments",
    { id: enrollment.id, is_active: false },
    {
      is_active: true,
      is_verified: true,
      verified_at: nowIso,
      device_fingerprint_hash: fingerprint,
      device_user_agent_hash: sha256Hex(input.userAgent ?? ""),
      device_registered_at: nowIso,
      device_registered_ip: input.ip ?? null,
      updated_at: nowIso,
      setup_failed_attempts: 0,
    },
  );
  if (updated.length === 0) throw new TotpError("ALREADY_ENROLLED", "TOTP is already enrolled.");
  const active = updated[0] as unknown as AdminTotpEnrollmentRow;

  await recordAttempt("setup", email, input.ip ?? null, true, { store, now });
  await recordEvent(
    { enrollmentId: enrollment.id, email, eventType: "setup_completed", deviceFingerprintHash: fingerprint, ipAddress: input.ip ?? null },
    { store, now },
  );
  await recordEvent(
    { enrollmentId: enrollment.id, email, eventType: "verify_success", deviceFingerprintHash: fingerprint, ipAddress: input.ip ?? null },
    { store, now },
  );
  const session = await createSession(enrollment.id, email, fingerprint, input.ip ?? null, input.userAgent ?? null, { store, now });
  return { enrollment: active, rawToken: session.rawToken, session };
}
