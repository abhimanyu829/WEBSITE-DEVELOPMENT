import { randomUUID } from "node:crypto";
import { getStore, type BaseStore } from "@getlayers/db";
import { getAdminTotpConfig } from "../config";
import { enrollmentAad, encryptSecret } from "../crypto/encrypt-secret";
import { generateRecoveryCodes, hashRecoveryCode } from "../crypto/recovery-codes";
import { recordEvent } from "../audit/record-event";
import { TotpError } from "../errors";
import { generateSecret } from "../totp/generate-secret";
import type { AdminTotpEnrollmentRow } from "../types";
import { getActiveEnrollment } from "./get-active-enrollment";

export interface StartEnrollmentInput {
  email: string;
  clerkUserId: string;
  issuer?: string;
  store?: BaseStore;
  now?: Date;
}

export interface StartEnrollmentResult {
  enrollmentId: string;
  secret: string;
  uri: string;
  qrDataUrl: string;
  recoveryCodes: string[];
}

/** Starts a pending TOTP enrollment. Only one active enrollment is allowed platform-wide. */
export async function startEnrollment(input: StartEnrollmentInput): Promise<StartEnrollmentResult> {
  const store = input.store ?? getStore();
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  if (!email) throw new TotpError("INVALID_FORMAT", "Admin email is required.");
  if (!input.clerkUserId) throw new TotpError("INVALID_FORMAT", "Admin identity is required.");

  const existingActive = await getActiveEnrollment(null, { store });
  if (existingActive) throw new TotpError("ALREADY_ENROLLED", "TOTP is already enrolled.");

  // Config/key validation happens before any database mutation.
  getAdminTotpConfig();
  const generated = await generateSecret(email, input.issuer);
  const recoveryCodes = generateRecoveryCodes(10);
  const recoveryHashes = recoveryCodes.map((code) => hashRecoveryCode(code));

  const existingPending = await store.list<AdminTotpEnrollmentRow>("admin_totp_enrollments", {
    email,
    is_active: false,
    revoked_at: null,
  });
  for (const pending of existingPending) {
    await store.updateRows(
      "admin_totp_enrollments",
      { id: pending.id },
      { revoked_at: now.toISOString(), revoked_reason: "setup_restarted", updated_at: now.toISOString() },
    );
  }

  const enrollmentId = randomUUID();
  const aad = enrollmentAad(email, enrollmentId);
  const encrypted = encryptSecret(generated.secret, aad);
  const nowIso = now.toISOString();
  const row: AdminTotpEnrollmentRow = {
    id: enrollmentId,
    email,
    clerk_user_id: input.clerkUserId,
    totp_secret_ciphertext: encrypted.ciphertext,
    totp_secret_nonce: encrypted.nonce,
    totp_secret_key_id: encrypted.keyId,
    totp_secret_version: 1,
    is_active: false,
    is_verified: false,
    verified_at: null,
    device_fingerprint_hash: null,
    device_user_agent_hash: null,
    device_registered_at: null,
    device_registered_ip: null,
    recovery_codes_hashes: recoveryHashes,
    recovery_codes_remaining: recoveryCodes.length,
    recovery_last_used_at: null,
    setup_failed_attempts: 0,
    enrolled_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
    revoked_at: null,
    revoked_reason: null,
  };
  await store.insertRow("admin_totp_enrollments", row as unknown as Record<string, unknown>);
  await recordEvent({ enrollmentId, email, eventType: "setup_started" }, { store, now });

  return {
    enrollmentId,
    secret: generated.secret,
    uri: generated.uri,
    qrDataUrl: generated.qrDataUrl,
    recoveryCodes,
  };
}
