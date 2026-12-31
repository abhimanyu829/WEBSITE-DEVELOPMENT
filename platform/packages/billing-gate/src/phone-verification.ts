import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { AppError } from "@getlayers/shared";
import type {
  BillingGateStore,
  BillingPhoneVerificationDelivery,
  BillingPhoneVerificationRow,
} from "./types";
import { billablePhone, normalizePhone } from "./validation";
import { appendBillingProfileEvent, getBillingProfileRow } from "./verification";

export const PHONE_OTP_LENGTH = 6;
export const PHONE_OTP_TTL_MS = 10 * 60 * 1000;
export const PHONE_OTP_MAX_ATTEMPTS = 5;
export const PHONE_OTP_MAX_SENDS_PER_ORG_PER_HOUR = 3;
export const PHONE_OTP_MAX_SENDS_PER_PHONE_PER_DAY = 10;

export function generatePhoneOtpCode(rand: (min: number, max: number) => number = randomInt): string {
  let code = "";
  for (let i = 0; i < PHONE_OTP_LENGTH; i += 1) {
    code += String(rand(0, 10));
  }
  return code;
}

export function normalizePhoneOtpCode(code: string): string {
  return code.trim().replace(/\s+/g, "");
}

/** Only SHA-256 hash is ever persisted; plain OTP is never stored or logged. */
export function hashPhoneOtpCode(code: string): string {
  return createHash("sha256").update(normalizePhoneOtpCode(code)).digest("hex");
}

function safeEqualHex(expectedHex: string, providedHex: string): boolean {
  try {
    const a = Buffer.from(expectedHex, "hex");
    const b = Buffer.from(providedHex, "hex");
    if (a.length === 0 || a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export interface SendPhoneVerificationInput {
  store: BillingGateStore;
  orgId: string;
  userId?: string | null;
  phone?: string | undefined;
  now?: Date;
  deliver: BillingPhoneVerificationDelivery;
  generateCode?: () => string;
}

export interface SendPhoneVerificationResult {
  verificationId: string;
  expiresAt: string;
  phoneChanged: boolean;
  delivered: boolean;
}

/**
 * Issues a fresh 6-digit numeric SMS OTP for the billing phone number.
 * Rate limits: 3 sends/hour/workspace, 10 sends/day/phone number.
 * Changing phone immediately resets billing_phone_verified and invalidates old OTPs.
 */
export async function sendBillingPhoneVerification(input: SendPhoneVerificationInput): Promise<SendPhoneVerificationResult> {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const store = input.store;
  const existingProfile = await getBillingProfileRow(store, input.orgId);

  const rawCandidate = String(input.phone ?? existingProfile?.phone ?? "").trim();
  const targetPhone = rawCandidate ? normalizePhone(rawCandidate) : null;
  if (!targetPhone || !billablePhone(targetPhone)) {
    throw new AppError("VALIDATION_ERROR", "Save a valid international phone number (e.g. +919876543210) before requesting an OTP.", 400);
  }

  const orgSends = await store.list<BillingPhoneVerificationRow>("billing_phone_verifications", { org_id: input.orgId });
  const hourAgo = nowMs - 60 * 60 * 1000;
  const recentOrg = orgSends.filter((row) => {
    const created = Date.parse(String(row.created_at ?? ""));
    return !Number.isFinite(created) || (created > hourAgo && created <= nowMs);
  });
  if (recentOrg.length >= PHONE_OTP_MAX_SENDS_PER_ORG_PER_HOUR) {
    throw new AppError("RATE_LIMITED", "Too many OTP requests for this workspace. Try again in an hour.", 429, {
      code: "BILLING_PHONE_OTP_RATE_LIMITED",
      limit: PHONE_OTP_MAX_SENDS_PER_ORG_PER_HOUR,
      window: "1h",
    });
  }

  const phoneSends = await store.list<BillingPhoneVerificationRow>("billing_phone_verifications", { phone: targetPhone });
  const dayAgo = nowMs - 24 * 60 * 60 * 1000;
  const recentPhone = phoneSends.filter((row) => {
    const created = Date.parse(String(row.created_at ?? ""));
    return !Number.isFinite(created) || (created > dayAgo && created <= nowMs);
  });
  if (recentPhone.length >= PHONE_OTP_MAX_SENDS_PER_PHONE_PER_DAY) {
    throw new AppError("RATE_LIMITED", "Too many OTP requests for this phone number. Try again tomorrow.", 429, {
      code: "BILLING_PHONE_OTP_RATE_LIMITED",
      limit: PHONE_OTP_MAX_SENDS_PER_PHONE_PER_DAY,
      window: "24h",
    });
  }

  let phoneChanged = false;
  const existingPhone = existingProfile?.phone ? normalizePhone(String(existingProfile.phone)) ?? String(existingProfile.phone).trim() : null;
  if (existingProfile && existingPhone !== targetPhone) {
    await store.updateRows(
      "billing_profiles",
      { id: existingProfile.id },
      { phone: targetPhone, billing_phone_verified: false, billing_phone_verified_at: null, updated_at: nowIso },
    );
    phoneChanged = true;
    await appendBillingProfileEvent({
      store,
      orgId: input.orgId,
      actorUserId: input.userId ?? null,
      eventType: "billing_phone_changed",
      metadata: { verificationReset: true },
    });
  }

  const pendingOrg = await store.list<BillingPhoneVerificationRow>("billing_phone_verifications", {
    org_id: input.orgId,
    consumed_at: null,
    invalidated_at: null,
  });
  for (const pendingRow of pendingOrg) {
    await store.updateRows("billing_phone_verifications", { id: pendingRow.id }, { invalidated_at: nowIso });
  }

  const code = (input.generateCode ?? (() => generatePhoneOtpCode()))();
  const expiresAt = new Date(nowMs + PHONE_OTP_TTL_MS).toISOString();
  const row = await store.insertRow("billing_phone_verifications", {
    org_id: input.orgId,
    phone: targetPhone,
    code_hash: hashPhoneOtpCode(code),
    expires_at: expiresAt,
    attempts: 0,
    max_attempts: PHONE_OTP_MAX_ATTEMPTS,
    consumed_at: null,
    invalidated_at: null,
    delivery_status: "pending",
    delivery_error: null,
    provider_message_id: null,
    metadata: {},
    created_at: nowIso,
  });

  let delivered = false;
  try {
    const outcome = await input.deliver({ to: targetPhone, code, expiresAt });
    delivered = outcome && typeof outcome === "object" ? outcome.delivered : true;
    const providerMessageId = outcome && typeof outcome === "object" && outcome.providerMessageId ? outcome.providerMessageId : null;
    await store.updateRows(
      "billing_phone_verifications",
      { id: row.id },
      {
        delivery_status: delivered ? "sent" : "failed",
        delivery_error: delivered ? null : "provider did not confirm delivery",
        provider_message_id: providerMessageId,
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "delivery failed";
    await store.updateRows(
      "billing_phone_verifications",
      { id: row.id },
      { delivery_status: "failed", delivery_error: message.slice(0, 300) },
    );
    throw new AppError("SERVICE_UNAVAILABLE", "Could not send the SMS OTP right now. Please try again shortly.", 503, {
      code: "BILLING_PHONE_OTP_DELIVERY_FAILED",
    });
  }

  await appendBillingProfileEvent({
    store,
    orgId: input.orgId,
    actorUserId: input.userId ?? null,
    eventType: "phone_otp_sent",
    metadata: { expiresAt, delivered },
  });

  return { verificationId: String(row.id), expiresAt, phoneChanged, delivered };
}

export interface VerifyPhoneOtpInput {
  store: BillingGateStore;
  orgId: string;
  userId?: string | null;
  code: string;
  now?: Date;
}

export interface VerifyPhoneOtpResult {
  verified: boolean;
  verifiedAt: string;
}

/**
 * Verifies the latest active 6-digit numeric OTP for the workspace billing phone.
 * Fail-closed: expired, exhausted, mismatched, or replayed codes are rejected.
 */
export async function verifyBillingPhoneCode(input: VerifyPhoneOtpInput): Promise<VerifyPhoneOtpResult> {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const store = input.store;
  const profile = await getBillingProfileRow(store, input.orgId);
  if (!profile) {
    throw new AppError("BILLING_PROFILE_MISSING", "Save your billing profile before verifying your mobile number.", 404, {
      redirectTo: "/dashboard/billing-profile",
    });
  }
  const phone = profile.phone ? normalizePhone(String(profile.phone)) ?? String(profile.phone).trim() : "";
  if (!phone) {
    throw new AppError("VALIDATION_ERROR", "Save a valid phone number before verifying.", 400);
  }
  const candidates = await store.list<BillingPhoneVerificationRow>(
    "billing_phone_verifications",
    { org_id: input.orgId, phone },
    { orderBy: "created_at", ascending: false },
  );
  const active = candidates.find((row) => !row.consumed_at && !row.invalidated_at);
  if (!active) {
    throw new AppError("BILLING_PHONE_OTP_NOT_FOUND", "No active OTP was found. Request a new OTP.", 400, {
      code: "BILLING_PHONE_OTP_NOT_FOUND",
    });
  }
  const expiresMs = Date.parse(String(active.expires_at));
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    await store.updateRows("billing_phone_verifications", { id: active.id }, { invalidated_at: nowIso });
    throw new AppError("BILLING_PHONE_OTP_EXPIRED", "This OTP has expired. Request a new OTP.", 400, {
      code: "BILLING_PHONE_OTP_EXPIRED",
    });
  }
  const maxAttempts = Number(active.max_attempts ?? PHONE_OTP_MAX_ATTEMPTS);
  const currentAttempts = Number(active.attempts ?? 0);
  if (currentAttempts >= maxAttempts) {
    await store.updateRows("billing_phone_verifications", { id: active.id }, { invalidated_at: nowIso });
    throw new AppError("BILLING_PHONE_OTP_TOO_MANY_ATTEMPTS", "Too many incorrect attempts. Request a new OTP.", 429, {
      code: "BILLING_PHONE_OTP_TOO_MANY_ATTEMPTS",
    });
  }

  const normalized = normalizePhoneOtpCode(input.code);
  const expected = String(active.code_hash ?? "");
  const matches = /^\d{6}$/.test(normalized) && safeEqualHex(expected, hashPhoneOtpCode(normalized));
  const nextAttempts = currentAttempts + 1;
  if (!matches) {
    const exhausted = nextAttempts >= maxAttempts;
    const updated = await store.updateRows(
      "billing_phone_verifications",
      { id: active.id, attempts: currentAttempts, consumed_at: null, invalidated_at: null },
      exhausted ? { attempts: nextAttempts, invalidated_at: nowIso } : { attempts: nextAttempts },
    );
    if (updated.length === 0) {
      throw new AppError("BILLING_PHONE_OTP_TOO_MANY_ATTEMPTS", "Verification attempt conflicted. Request a new OTP.", 429, {
        code: "BILLING_PHONE_OTP_TOO_MANY_ATTEMPTS",
      });
    }
    if (exhausted) {
      throw new AppError("BILLING_PHONE_OTP_TOO_MANY_ATTEMPTS", "Too many incorrect attempts. Request a new OTP.", 429, {
        code: "BILLING_PHONE_OTP_TOO_MANY_ATTEMPTS",
      });
    }
    throw new AppError("BILLING_PHONE_OTP_INVALID", "That OTP is incorrect.", 400, {
      code: "BILLING_PHONE_OTP_INVALID",
      attemptsRemaining: Math.max(0, maxAttempts - nextAttempts),
    });
  }

  const consumed = await store.updateRows(
    "billing_phone_verifications",
    { id: active.id, attempts: currentAttempts, consumed_at: null, invalidated_at: null },
    { attempts: nextAttempts, consumed_at: nowIso },
  );
  if (consumed.length === 0) {
    throw new AppError("BILLING_PHONE_OTP_NOT_FOUND", "This OTP was already used. Request a new OTP.", 400, {
      code: "BILLING_PHONE_OTP_NOT_FOUND",
    });
  }

  const verifiedProfile = await store.updateRows(
    "billing_profiles",
    { id: profile.id, phone },
    { billing_phone_verified: true, billing_phone_verified_at: nowIso, updated_at: nowIso },
  );
  if (verifiedProfile.length === 0) {
    throw new AppError("BILLING_PHONE_OTP_NOT_FOUND", "Phone number changed during verification. Request a new OTP.", 409, {
      code: "BILLING_PHONE_OTP_NOT_FOUND",
    });
  }

  await appendBillingProfileEvent({
    store,
    orgId: input.orgId,
    actorUserId: input.userId ?? null,
    eventType: "phone_verified",
    metadata: { verificationId: active.id },
  });

  return { verified: true, verifiedAt: nowIso };
}

